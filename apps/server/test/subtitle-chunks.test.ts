import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHROME_DESKTOP_PROFILE, decidePlayback, NO_HW, type ProbedFile } from '@opex/shared';
import { loadConfig } from '../src/config';
import { buildHlsCommand, runSeekS } from '../src/playback/ffmpeg';
import { items, libraries, mediaFiles, mediaStreams, type MediaStream } from '../src/db/schema';
import { ensureVttChunk, sliceVtt, SUB_CHUNK_S, subtitlePlaylist } from '../src/playback/subtitles';
import { createTestEnv, type TestEnv } from './helpers';

const cfg = loadConfig();
const hasFfmpeg = spawnSync(cfg.ffmpegPath, ['-version']).status === 0;

const VTT = `WEBVTT

1
00:00:05.000 --> 00:00:07.000
early

2
00:00:19.500 --> 00:00:21.000
spans the boundary

3
00:00:25.000 --> 00:00:27.000
second chunk

4
01:00:01.000 --> 01:00:02.000
an hour in
`;

describe('subtitle chunks', () => {
  it('slices cues by start time, without duplicates across chunks', () => {
    expect(sliceVtt(VTT, 0, 20)).toBe('WEBVTT\n\n1\n00:00:05.000 --> 00:00:07.000\nearly\n\n2\n00:00:19.500 --> 00:00:21.000\nspans the boundary\n');
    expect(sliceVtt(VTT, 20, 40)).toContain('second chunk');
    expect(sliceVtt(VTT, 20, 40)).not.toContain('spans the boundary');
    expect(sliceVtt(VTT, 3600, 3620)).toContain('an hour in');
    expect(sliceVtt(VTT, 100, 120)).toBe('WEBVTT\n\n');
  });

  it('lists one playlist entry per chunk', () => {
    const pl = subtitlePlaylist(SUB_CHUNK_S * 2 + 5, 7);
    expect(pl).toContain(`#EXT-X-TARGETDURATION:${SUB_CHUNK_S}`);
    expect(pl.match(/^7\/\d+\.vtt$/gm)).toEqual(['7/0.vtt', '7/1.vtt', '7/2.vtt']);
    expect(pl).toContain('#EXTINF:5.000,\n7/2.vtt');
  });
});

describe.skipIf(!hasFfmpeg)('subtitle chunks from an embedded track (ffmpeg)', () => {
  let env: TestEnv;
  let stream: MediaStream;

  beforeAll(async () => {
    env = await createTestEnv();
    const srt = path.join(env.dir, 'subs.srt');
    fs.writeFileSync(
      srt,
      ['1', '00:00:05,000 --> 00:00:07,000', 'early', '', '2', '00:00:25,000 --> 00:00:27,000', 'second chunk', '', '3', '00:00:47,000 --> 00:00:49,000', 'third chunk', ''].join('\n'),
    );
    const mkv = path.join(env.dir, 'film.mkv');
    const r = spawnSync(cfg.ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=10:duration=60',
      '-i', srt,
      '-map', '0:v', '-map', '1:s', '-c:v', 'libx264', '-g', '20', '-preset', 'ultrafast', '-c:s', 'srt', mkv,
    ]);
    expect(r.status, r.stderr?.toString()).toBe(0);
    const lib = env.ctx.db.insert(libraries).values({ name: 'Films', type: 'movies', paths: [env.dir] }).returning().get();
    const item = env.ctx.db.insert(items).values({ libraryId: lib.id, kind: 'movie', title: 'Film', sortTitle: 'Film' }).returning().get();
    const file = env.ctx.db.insert(mediaFiles).values({ libraryId: lib.id, itemId: item.id, path: mkv, size: 1, mtime: 1, probeState: 'done', duration: 60 }).returning().get();
    stream = env.ctx.db.insert(mediaStreams).values({ fileId: file.id, idx: 1, type: 'subtitle', codec: 'subrip', language: 'eng' }).returning().get();
  });
  afterAll(() => env.close());

  it('extracts only the requested stretch, with absolute cue times', async () => {
    const at = (s: number) => Math.floor(s / SUB_CHUNK_S);
    const c1 = await ensureVttChunk(env.ctx, stream, at(25), 60);
    expect(c1).toMatch(/^(00:)?00:25\.000 --> (00:)?00:27\.000$/m); // ffmpeg writes MM:SS.mmm under an hour
    expect(c1).toContain('second chunk');
    expect(c1).not.toContain('early');
    expect(c1).not.toContain('third chunk');
    const c0 = await ensureVttChunk(env.ctx, stream, at(5), 60);
    expect(c0).toContain('early');
    expect(c0).not.toContain('second chunk');
  });
});

describe.skipIf(!hasFfmpeg)('transcoder subtitle side output (one read for video and subtitles)', () => {
  it('writes the text track alongside the video; cue times shift back to absolute', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opex-sideout-'));
    try {
      const srt = path.join(dir, 's.srt');
      fs.writeFileSync(srt, ['1', '00:00:25,000 --> 00:00:27,000', 'after the seek', '', '2', '00:00:41,000 --> 00:00:43,000', 'later', ''].join('\n'));
      const mkv = path.join(dir, 'f.mkv');
      const mk = spawnSync(cfg.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=10:duration=50', '-i', srt, '-map', '0:v', '-map', '1:s', '-c:v', 'libx264', '-g', '20', '-preset', 'ultrafast', '-c:s', 'srt', mkv]);
      expect(mk.status, mk.stderr?.toString()).toBe(0);
      const file: ProbedFile = {
        id: 1,
        container: 'matroska,webm',
        durationS: 50,
        bitrate: 500_000,
        hasKeyframeIndex: true,
        streams: [
          { id: 1, index: 0, type: 'video', codec: 'h264', profile: 'High', bitDepth: 8, width: 320, height: 180, fps: 10, isDefault: true, isForced: false, isSdh: false, external: false },
          { id: 2, index: 1, type: 'subtitle', codec: 'subrip', language: 'eng', isDefault: false, isForced: false, isSdh: false, external: false },
        ],
      };
      const decision = decidePlayback(file, CHROME_DESKTOP_PROFILE, { maxBitrate: null, hw: NO_HW });
      const side = path.join(dir, 'side.vtt');
      const argv = buildHlsCommand({ input: mkv, startS: 20, segmentS: 4, decision, videoIndex: 0, sourceHdr: null, sourceFps: 10, preset: 'fast', toneMap: 'bt2390', textSubtitles: [{ index: 1, out: side }] })
        .argv()
        .map((a) => (a === 'pipe:1' ? path.join(dir, 'video.mp4') : a));
      const run = spawnSync(cfg.ffmpegPath, argv);
      expect(run.status, run.stderr?.toString()).toBe(0);
      const raw = fs.readFileSync(side, 'utf8');
      // Written relative to the run's input seek (20 s, plus the remux nudge)…
      const seek = runSeekS(20, decision.video?.action === 'transcode');
      expect(raw).toContain('after the seek');
      expect(raw).not.toMatch(/^(00:)?00:25/m);
      // …and served at absolute film time.
      const chunk = sliceVtt(raw, 20, 30, seek);
      expect(chunk).toContain('00:00:25.000 --> 00:00:27.000');
      expect(chunk).toContain('after the seek');
      expect(chunk).not.toContain('later');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!hasFfmpeg)('a subtitle file in a Windows code page (ffmpeg)', () => {
  let env: TestEnv;
  afterAll(() => env?.close());

  it('keeps every line, accents and all, and leaves the file as it was', async () => {
    env = await createTestEnv();
    // Real: National Treasure's .en.srt is Spanish in Windows-1252; ffmpeg dropped 398 of 646 lines.
    const text = ['1', '00:00:01,000 --> 00:00:02,000', '\u00bfPor qu\u00e9?', '', '2', '00:00:03,000 --> 00:00:04,000', 'plain', '', '3', '00:00:05,000 --> 00:00:06,000', 'se\u00f1or', ''].join('\r\n');
    const srt = path.join(env.dir, 'film.en.srt');
    const bytes = Buffer.from([...text].map((c) => c.charCodeAt(0)));
    fs.writeFileSync(srt, bytes);
    const lib = env.ctx.db.insert(libraries).values({ name: 'Films', type: 'movies', paths: [env.dir] }).returning().get();
    const file = env.ctx.db.insert(mediaFiles).values({ libraryId: lib.id, path: path.join(env.dir, 'film.mkv'), size: 1, mtime: 1, probeState: 'done', duration: 60 }).returning().get();
    const st = env.ctx.db.insert(mediaStreams).values({ fileId: file.id, idx: -1, type: 'subtitle', codec: 'subrip', language: 'eng', externalPath: srt }).returning().get();
    const vtt = await ensureVttChunk(env.ctx, st, 0, 60);
    expect(vtt).toContain('¿Por qué?');
    expect(vtt).toContain('señor');
    expect(vtt.match(/-->/g)).toHaveLength(3);
    expect(fs.readFileSync(srt).equals(bytes)).toBe(true);
  });
});

describe.skipIf(!hasFfmpeg)('a subtitle file replaced since it was converted (ffmpeg)', () => {
  let env: TestEnv;
  afterAll(() => env?.close());

  it('is converted again', async () => {
    env = await createTestEnv();
    const srt = path.join(env.dir, 'film.en.srt');
    const write = (line: string) => fs.writeFileSync(srt, ['1', '00:00:01,000 --> 00:00:02,000', line, ''].join('\n'));
    write('first version');
    const lib = env.ctx.db.insert(libraries).values({ name: 'Films', type: 'movies', paths: [env.dir] }).returning().get();
    const file = env.ctx.db.insert(mediaFiles).values({ libraryId: lib.id, path: path.join(env.dir, 'film.mkv'), size: 1, mtime: 1, probeState: 'done', duration: 60 }).returning().get();
    const st = env.ctx.db.insert(mediaStreams).values({ fileId: file.id, idx: -1, type: 'subtitle', codec: 'subrip', language: 'eng', externalPath: srt }).returning().get();
    expect(await ensureVttChunk(env.ctx, st, 0, 60)).toContain('first version');
    write('a better one');
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(srt, later, later);
    expect(await ensureVttChunk(env.ctx, st, 0, 60)).toContain('a better one');
  });
});
