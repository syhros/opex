import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { eq, like } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ORIGINAL_MAX_BITRATE, type OfflineDevice, type OfflineJob, type OfflinePlan, type ProbedFile, type ProbedStream } from '@opex/shared';
import { loadConfig } from '../src/config';
import { hashPassword } from '../src/auth/auth';
import { mediaFiles, mediaStreams, users } from '../src/db/schema';
import { setTiming } from '../src/services/subtitleTiming';
import { retimeVtt } from '../src/playback/subtitles';
import { copySize, planCopy, planOriginal, shortCopy } from '../src/offline/service';
import { startFakeTmdb, type FakeTmdb } from './fake-tmdb';
import { createTestEnv, type TestEnv } from './helpers';

const cfg = loadConfig();
const hasFfmpeg = spawnSync(cfg.ffmpegPath, ['-version']).status === 0;
const NO_HW = { hw: { nvenc: false, nvdec: false, hevcNvenc: false, tonemapCuda: false, tonemapx: true }, hwEnabled: false } as never;

function file(streams: Partial<ProbedStream>[], container = 'mkv', bitrate = 3_000_000): ProbedFile {
  return {
    id: 1,
    container,
    durationS: 600,
    bitrate,
    hasKeyframeIndex: true,
    path: '/media/x',
    streams: streams.map((s, i) => ({ id: i + 1, index: i, external: false, isDefault: i < 2, isForced: false, isSdh: false, ...s }) as ProbedStream),
  };
}

describe('retimeVtt', () => {
  const vtt = 'WEBVTT\n\n1\n00:00:01.000 --> 00:00:03.000\nOne\n\n00:01:00.000 --> 00:01:02.500 align:start\nTwo\n';
  it('moves every cue to original × speed + offset, keeping cue settings', () => {
    const out = retimeVtt(vtt, 2, 1);
    expect(out).toContain('00:00:03.000 --> 00:00:05.000\nOne');
    expect(out).toContain('00:01:02.000 --> 00:01:04.500 align:start');
    const slow = retimeVtt(vtt, 0, 25 / 23.976);
    expect(slow).toContain('00:01:02.563 --> ');
  });
  it('drops cues pushed before the start, and clamps one that straddles it', () => {
    const out = retimeVtt(vtt, -2, 1);
    expect(out).toContain('00:00:00.000 --> 00:00:01.000\nOne');
    expect(retimeVtt(vtt, -5, 1)).not.toContain('One');
    expect(retimeVtt(vtt, 0, 1)).toBe(vtt);
    expect(out.startsWith('WEBVTT')).toBe(true);
  });
});

describe('shortCopy', () => {
  it('flags a copy well short of the source, in minutes', () => {
    expect(shortCopy(6544, 190)).toBe('Only the first 3 of 109 minutes could be copied: the file on the server looks damaged from there on.');
    expect(shortCopy(6544, 6500)).toBeNull();
    expect(shortCopy(6544, null)).toBeNull(); // can't tell
    expect(shortCopy(60, 5)).toBeNull(); // too short to judge
  });
});

describe('planCopy', () => {
  it('repackages H.264 and AAC that already fit the quality', () => {
    const d = planCopy(
      file([
        { type: 'video', codec: 'h264', width: 1920, height: 1080, profile: 'High', level: 40, bitDepth: 8 },
        { type: 'audio', codec: 'aac', channels: 2 },
      ]),
      'high',
      null,
      NO_HW,
    );
    expect(d.video?.action).toBe('copy');
    expect(d.audio?.action).toBe('copy');
  });

  it('converts 4K HEVC to the quality’s height and bitrate, with stereo AAC', () => {
    const d = planCopy(
      file(
        [
          { type: 'video', codec: 'hevc', width: 3840, height: 1608, profile: 'Main 10', bitDepth: 10, hdr: 'hdr10' },
          { type: 'audio', codec: 'eac3', channels: 6 },
        ],
        'mkv',
        40_000_000,
      ),
      'standard',
      null,
      NO_HW,
    );
    expect(d.video).toMatchObject({ action: 'transcode', codec: 'h264', width: 1280, height: 536, toneMap: true });
    expect(d.video!.bitrate).toBeLessThanOrEqual(2_500_000);
    expect(d.audio).toMatchObject({ action: 'transcode', codec: 'aac', channels: 2 });
  });
});

/** An iPad with an HDR screen, as its <video> element answers. */
const IPAD: OfflineDevice = { hevc: true, hevcTenBit: true, av1: false, hdr: true, fourK: true, audio: ['aac', 'mp3', 'ac3', 'eac3', 'alac'] };

describe('planOriginal', () => {
  const hevc = (over: Partial<ProbedStream> = {}): Partial<ProbedStream> => ({ type: 'video', codec: 'hevc', width: 1920, height: 1080, profile: 'Main 10', bitDepth: 10, bitrate: 3_000_000, ...over });
  const eac3: Partial<ProbedStream> = { type: 'audio', codec: 'eac3', channels: 6, bitrate: 640_000 };
  const plan = (f: ProbedFile, device: Partial<OfflineDevice> = {}) => planOriginal(f, null, NO_HW, { ...IPAD, ...device });

  it('copies HEVC (tagged hvc1) and the sound the device plays', () => {
    const p = plan(file([hevc(), eac3], 'mkv', 3_700_000));
    expect(p.why).toBeNull();
    expect(p.decision.video).toMatchObject({ action: 'copy', codec: 'hevc', tagHvc1: true });
    expect(p.decision.audio).toMatchObject({ action: 'copy', codec: 'eac3' });
    expect(copySize(file([hevc(), eac3]), p.decision, 1)).toBe((3_640_000 / 8) * 600);
  });

  it('converts only the sound when the device can’t play it', () => {
    for (const p of [plan(file([hevc(), eac3]), { audio: ['aac'] }), plan(file([hevc(), { type: 'audio', codec: 'truehd', channels: 8, bitrate: 4_000_000 }], 'mkv', 7_100_000))]) {
      expect(p.why).toBeNull();
      expect(p.decision.video?.action).toBe('copy');
      expect(p.decision.audio).toMatchObject({ action: 'transcode', codec: 'aac', channels: 2 });
    }
  });

  it('asks about HEVC, 10-bit and HDR separately', () => {
    const eight = file([hevc({ profile: 'Main', bitDepth: 8 }), eac3]);
    const ten = file([hevc(), eac3]);
    const hdr = file([hevc({ hdr: 'hdr10' }), eac3]);
    const why = (f: ProbedFile, d: Partial<OfflineDevice>) => plan(f, d).why;
    expect([eight, ten, hdr].map((f) => why(f, {}))).toEqual([null, null, null]);
    expect([eight, ten, hdr].map((f) => why(f, { hdr: false }))).toEqual([null, null, 'device']);
    expect([eight, ten, hdr].map((f) => why(f, { hdr: false, hevcTenBit: false }))).toEqual([null, 'device', 'device']);
    expect([eight, ten, hdr].map((f) => why(f, { hdr: false, hevcTenBit: false, hevc: false }))).toEqual(['device', 'device', 'device']);
    expect(plan(ten, { hevc: false }).decision.video).toMatchObject({ action: 'transcode', codec: 'h264', height: 1080 });
  });

  it('converts what’s over the limit, judging the kept sound and not every track', () => {
    const remux = plan(file([hevc({ width: 3840, height: 2160, hdr: 'hdr10', bitrate: 60_000_000 }), eac3], 'mkv', 70_000_000));
    expect(remux).toMatchObject({ why: 'size', bitrate: 60_640_000 });
    expect(remux.decision.video).toMatchObject({ action: 'transcode', codec: 'h264', height: 1080, toneMap: true });
    // 13.6 Mbps of picture and kept sound, in a file that's 18 with its other tracks.
    const tracks = file([hevc({ bitrate: 13_000_000 }), eac3, { type: 'audio', codec: 'truehd', channels: 8, bitrate: 4_400_000 }], 'mkv', 18_040_000);
    expect(plan(tracks).why).toBeNull();
    // No figure for the picture: the file's, less its sound.
    expect(plan(file([hevc({ bitrate: null }), eac3], 'mkv', ORIGINAL_MAX_BITRATE + 500_000)).why).toBe('size');
    expect(plan(file([hevc({ bitrate: null }), eac3], 'mkv', ORIGINAL_MAX_BITRATE - 500_000)).why).toBeNull();
  });

  it('says when no device could keep the picture', () => {
    expect(plan(file([hevc({ hdr: 'dv', dvProfile: 5, dvBlCompat: 0 }), eac3])).why).toBe('format');
    expect(plan(file([{ type: 'video', codec: 'h264', width: 1920, height: 1080, bitDepth: 8, interlaced: true }, eac3])).why).toBe('format');
  });

  it('hands over an MP4 as it is only when HEVC is tagged hvc1', () => {
    const aac: Partial<ProbedStream> = { type: 'audio', codec: 'aac', channels: 2, bitrate: 128_000 };
    expect(plan(file([hevc({ codecTag: 'hvc1' }), aac], 'mp4')).decision.mode).toBe('direct');
    for (const codecTag of ['hev1', 'dvh1', null]) {
      expect(plan(file([hevc({ codecTag }), aac], 'mp4')).decision).toMatchObject({ mode: 'remux', video: { action: 'copy', tagHvc1: true } });
    }
  });
});

describe.skipIf(!hasFfmpeg)('offline copies', () => {
  let env: TestEnv;
  let tmdb: FakeTmdb;
  let itemId: number;
  let convertId: number;
  let damagedId: number;
  let hevcId: number;
  let hevcPath: string;
  let otherCookie: string;

  beforeAll(async () => {
    tmdb = await startFakeTmdb();
    env = await createTestEnv({ tmdbApiBase: tmdb.apiBase, tmdbImageBase: tmdb.imageBase, ffmpegPath: cfg.ffmpegPath, ffprobePath: cfg.ffprobePath });
    env.ctx.settings.setTmdbKey('good-key');
    env.ctx.settings.update({ trickplay: false });
    env.ctx.library.registerJobs();
    env.ctx.jobs.start();
    const dir = path.join(env.dir, 'media', 'Movies', 'Offline Test (2020)');
    fs.mkdirSync(dir, { recursive: true });
    const srt = path.join(env.dir, 'subs.srt');
    fs.writeFileSync(srt, '1\n00:00:01,000 --> 00:00:03,000\nHello offline\n\n2\n00:00:04,000 --> 00:00:06,000\nSecond line\n');
    const media = path.join(dir, 'Offline Test (2020).mkv');
    const r = spawnSync(cfg.ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=24:d=8',
      '-f', 'lavfi', '-i', 'sine=f=440:d=8',
      '-i', srt,
      '-map', '0', '-map', '1', '-map', '2',
      '-c:v', 'libx264', '-preset', 'veryfast', '-g', '48', '-c:a', 'aac', '-c:s', 'srt',
      '-metadata:s:s:0', 'language=eng',
      media,
    ]);
    expect(r.status, r.stderr?.toString()).toBe(0);
    // MPEG-4 Part 2 video and MP3 audio: phones need both converted.
    const old = path.join(env.dir, 'media', 'Movies', 'Convert Test (2021)', 'Convert Test (2021).mkv');
    fs.mkdirSync(path.dirname(old), { recursive: true });
    const r2 = spawnSync(cfg.ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=24:d=4',
      '-f', 'lavfi', '-i', 'sine=f=440:d=4',
      '-c:v', 'mpeg4', '-c:a', 'libmp3lame', old,
    ]);
    expect(r2.status, r2.stderr?.toString()).toBe(0);
    // Damaged like a download that broke part-way: the header says 150 s, but past the first
    // third the file is all zeros.
    const whole = path.join(env.dir, 'whole.mkv');
    const r3 = spawnSync(cfg.ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=10:d=150',
      '-f', 'lavfi', '-i', 'sine=f=440:d=150',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '20', '-c:a', 'aac', whole,
    ]);
    expect(r3.status, r3.stderr?.toString()).toBe(0);
    const bytes = fs.readFileSync(whole);
    bytes.fill(0, Math.floor(bytes.length / 3));
    const damaged = path.join(env.dir, 'media', 'Movies', 'Damaged Test (2022)', 'Damaged Test (2022).mkv');
    fs.mkdirSync(path.dirname(damaged), { recursive: true });
    fs.writeFileSync(damaged, bytes);
    // 10-bit HEVC and E-AC-3 5.1, as many episodes are.
    hevcPath = path.join(env.dir, 'media', 'Movies', 'Hevc Test (2023)', 'Hevc Test (2023).mkv');
    fs.mkdirSync(path.dirname(hevcPath), { recursive: true });
    const r4 = spawnSync(cfg.ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=24:d=6',
      '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=5.1:d=6',
      '-c:v', 'libx265', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p10le', '-x265-params', 'log-level=error', '-c:a', 'eac3', '-b:a', '384k', '-t', '6', hevcPath,
    ]);
    expect(r4.status, r4.stderr?.toString()).toBe(0);
    const lib = await env.app.inject({ method: 'POST', url: '/api/libraries', headers: { cookie: env.cookie }, payload: { name: 'Films', type: 'movies', paths: [path.dirname(dir)] } });
    expect(lib.statusCode, lib.body).toBe(201);
    const t0 = Date.now();
    for (;;) {
      const c = env.ctx.jobs.counts();
      const offline = env.ctx.db.select().from(mediaFiles).where(like(mediaFiles.path, '%Offline Test%')).get();
      const convert = env.ctx.db.select().from(mediaFiles).where(like(mediaFiles.path, '%Convert Test%')).get();
      const broken = env.ctx.db.select().from(mediaFiles).where(like(mediaFiles.path, '%Damaged Test%')).get();
      const hevc = env.ctx.db.select().from(mediaFiles).where(like(mediaFiles.path, '%Hevc Test%')).get();
      if (hevc?.itemId && hevc.probeState === 'done' && offline?.itemId && convert?.itemId && broken?.itemId && offline.probeState === 'done' && convert.probeState === 'done' && broken.probeState === 'done' && c.queued === 0 && c.running === 0) {
        itemId = offline.itemId;
        convertId = convert.itemId;
        damagedId = broken.itemId;
        hevcId = hevc.itemId;
        break;
      }
      if (Date.now() - t0 > 60_000) throw new Error('scan did not finish');
      await new Promise((res) => setTimeout(res, 100));
    }
    // A second user who can't see the films library.
    const other = env.ctx.db
      .insert(users)
      .values({ username: 'guest', passwordHash: await hashPassword('password123'), isAdmin: false, libraryIds: [] })
      .returning()
      .get();
    otherCookie = `opex_session=${env.ctx.auth.createSession(other.id, 'vitest').token}`;
  }, 90_000);

  afterAll(async () => {
    await env.ctx.jobs.stop();
    await env.close();
    await tmdb.close();
  });

  const waitReady = async (key: string): Promise<OfflineJob> => {
    const t0 = Date.now();
    for (;;) {
      const res = await env.app.inject({ method: 'GET', url: `/api/offline/${key}`, headers: { cookie: env.cookie } });
      expect(res.statusCode, res.body).toBe(200);
      const job = res.json<OfflineJob>();
      if (job.state === 'ready' || job.state === 'failed') return job;
      if (Date.now() - t0 > 60_000) throw new Error('copy not ready');
      await new Promise((r) => setTimeout(r, 200));
    }
  };

  it('makes an MP4 the phone can fetch in pieces, with the subtitles as WebVTT', async () => {
    const res = await env.app.inject({ method: 'POST', url: '/api/offline', headers: { cookie: env.cookie }, payload: { itemId, quality: 'standard' } });
    expect(res.statusCode, res.body).toBe(200);
    const job = await waitReady(res.json<OfflineJob>().key);
    expect(job.state, job.error ?? '').toBe('ready');
    expect(job.summary).toBe('Repackaged');
    expect(job.size).toBeGreaterThan(1000);

    const part = await env.app.inject({ method: 'GET', url: job.url!, headers: { cookie: env.cookie, range: 'bytes=0-99' } });
    expect(part.statusCode).toBe(206);
    expect(part.headers['content-range']).toBe(`bytes 0-99/${job.size}`);
    expect(part.headers['content-type']).toBe('video/mp4');
    // An ordinary MP4 with its index first: "ftyp", then "moov" before the media.
    const whole = await env.app.inject({ method: 'GET', url: job.url!, headers: { cookie: env.cookie } });
    const buf = whole.rawPayload;
    expect(buf.subarray(4, 8).toString()).toBe('ftyp');
    expect(buf.indexOf('moov')).toBeLessThan(buf.indexOf('mdat'));

    expect(job.subtitles).toHaveLength(1);
    const vtt = await env.app.inject({ method: 'GET', url: job.subtitles[0]!.url, headers: { cookie: env.cookie } });
    expect(vtt.statusCode).toBe(200);
    expect(vtt.body).toContain('WEBVTT');
    expect(vtt.body).toContain('Hello offline');

    // Asking again finds the same copy.
    const again = await env.app.inject({ method: 'POST', url: '/api/offline', headers: { cookie: env.cookie }, payload: { itemId, quality: 'standard' } });
    expect(again.json<OfflineJob>()).toMatchObject({ key: job.key, state: 'ready' });
  }, 90_000);

  it('builds the subtitle timing set for the file into the offline subtitles', async () => {
    const res = await env.app.inject({ method: 'POST', url: '/api/offline', headers: { cookie: env.cookie }, payload: { itemId, quality: 'standard' } });
    const job = await waitReady(res.json<OfflineJob>().key);
    const sub = env.ctx.db.select().from(mediaStreams).where(eq(mediaStreams.id, job.subtitles[0]!.streamId)).get()!;
    const fetchVtt = async () => (await env.app.inject({ method: 'GET', url: job.subtitles[0]!.url, headers: { cookie: env.cookie } })).body;
    const firstStart = (v: string) => {
      // hh:mm:ss.mmm or mm:ss.mmm
      const t = /((?:\d+:)?\d{1,2}:\d{2}\.\d{3}) -->/.exec(v)![1]!;
      return t.split(':').reduce((s, p) => s * 60 + Number(p), 0);
    };
    const plain = firstStart(await fetchVtt());
    setTiming(env.ctx, sub.fileId, sub, { offsetS: 1.5, speed: 1, source: 'manual' });
    const timed = await fetchVtt();
    expect(firstStart(timed)).toBeCloseTo(plain + 1.5, 3);
    expect(timed).toContain('Hello offline');
    setTiming(env.ctx, sub.fileId, sub, { offsetS: 0, speed: 1, source: 'manual' });
    expect(firstStart(await fetchVtt())).toBeCloseTo(plain, 3);
  }, 90_000);

  it('won’t hand over a copy that stops early because the file is damaged', async () => {
    const res = await env.app.inject({ method: 'POST', url: '/api/offline', headers: { cookie: env.cookie }, payload: { itemId: damagedId, quality: 'saver' } });
    expect(res.statusCode, res.body).toBe(200);
    // The same goes for Original video, which only repackages it.
    for (const { key } of [res.json<OfflineJob>(), await post({ itemId: damagedId, quality: 'original', device: IPAD })]) {
      const job = await waitReady(key);
      expect(job.state).toBe('failed');
      expect(job.error).toMatch(/^Only the first \d of 3 minutes could be copied/);
      expect(fs.readdirSync(env.ctx.offline.dir()).filter((f) => f.startsWith(key))).toEqual([]);
    }
  }, 90_000);

  it('a finished copy the phone has goes within the hour, not after three days', async () => {
    const res = await env.app.inject({ method: 'POST', url: '/api/offline', headers: { cookie: env.cookie }, payload: { itemId: convertId, quality: 'standard' } });
    const job = await waitReady(res.json<OfflineJob>().key);
    expect(job.state, job.error ?? '').toBe('ready');
    const file = path.join(env.ctx.offline.dir(), `${job.key}.mp4`);
    const done = await env.app.inject({ method: 'DELETE', url: `/api/offline/${job.key}`, headers: { cookie: env.cookie } });
    expect(done.statusCode).toBe(204);
    env.ctx.offline.sweep(Date.now() + 30 * 60 * 1000);
    expect(fs.existsSync(file)).toBe(true);
    env.ctx.offline.sweep(Date.now() + 61 * 60 * 1000);
    expect(fs.existsSync(file)).toBe(false);
  }, 90_000);

  it('converts video and audio phones can’t play into H.264 and AAC', async () => {
    const res = await env.app.inject({ method: 'POST', url: '/api/offline', headers: { cookie: env.cookie }, payload: { itemId: convertId, quality: 'saver' } });
    expect(res.statusCode, res.body).toBe(200);
    const job = await waitReady(res.json<OfflineJob>().key);
    expect(job.state, job.error ?? '').toBe('ready');
    expect(job.summary).toMatch(/^Transcode/);
    const out = path.join(env.ctx.offline.dir(), `${job.key}.mp4`);
    const probe = spawnSync(cfg.ffprobePath, ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', out]);
    expect(probe.stdout.toString().split(/\s+/).filter(Boolean).sort()).toEqual(['aac', 'h264']);
    // Made another way (here, another encoder preset), it's another copy with another key: a
    // phone halfway through the first starts over rather than join two encodes into one file.
    const before = env.ctx.settings.get().encoderPreset;
    env.ctx.settings.update({ encoderPreset: before === 'fast' ? 'quality' : 'fast' });
    try {
      const other = await env.app.inject({ method: 'POST', url: '/api/offline', headers: { cookie: env.cookie }, payload: { itemId: convertId, quality: 'saver' } });
      expect(other.json<OfflineJob>().key).not.toBe(job.key);
      // A repackaged copy (video copied) doesn't depend on the encoder: same key whatever the preset.
      const plain = (await env.app.inject({ method: 'POST', url: '/api/offline', headers: { cookie: env.cookie }, payload: { itemId, quality: 'standard' } })).json<OfflineJob>().key;
      env.ctx.settings.update({ encoderPreset: before });
      const plainAgain = (await env.app.inject({ method: 'POST', url: '/api/offline', headers: { cookie: env.cookie }, payload: { itemId, quality: 'standard' } })).json<OfflineJob>().key;
      expect(plainAgain === plain).toBe(true);
    } finally {
      env.ctx.settings.update({ encoderPreset: before });
    }
  }, 90_000);

  const post = async (payload: object) => (await env.app.inject({ method: 'POST', url: '/api/offline', headers: { cookie: env.cookie }, payload })).json<OfflineJob>();
  const probeStreams = (p: string) =>
    (JSON.parse(spawnSync(cfg.ffprobePath, ['-v', 'error', '-show_entries', 'stream=codec_name,codec_tag_string,channels', '-of', 'json', p]).stdout.toString()) as { streams: { codec_name: string; codec_tag_string: string; channels?: number }[] }).streams;
  const pictureHash = (p: string) => spawnSync(cfg.ffmpegPath, ['-v', 'error', '-i', p, '-map', '0:v:0', '-f', 'framemd5', '-']).stdout.toString().split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(',').pop()!.trim());

  it('Original video keeps the picture bit for bit, tagged hvc1, and the sound if the device plays it', async () => {
    const job = await waitReady((await post({ itemId: hevcId, quality: 'original', device: IPAD })).key);
    expect(job).toMatchObject({ state: 'ready', madeAs: 'original', summary: 'Repackaged' });
    const out = path.join(env.ctx.offline.dir(), `${job.key}.mp4`);
    expect(probeStreams(out)).toEqual([expect.objectContaining({ codec_name: 'hevc', codec_tag_string: 'hvc1' }), expect.objectContaining({ codec_name: 'eac3', channels: 6 })]);
    const frames = pictureHash(out);
    expect(frames).toHaveLength(144);
    expect(frames).toEqual(pictureHash(hevcPath));

    // A device without E-AC-3 gets another copy, under another key: same picture, AAC sound.
    const other = await waitReady((await post({ itemId: hevcId, quality: 'original', device: { ...IPAD, audio: ['aac'] } })).key);
    expect(other.key).not.toBe(job.key);
    const out2 = path.join(env.ctx.offline.dir(), `${other.key}.mp4`);
    expect(probeStreams(out2)).toEqual([expect.objectContaining({ codec_name: 'hevc', codec_tag_string: 'hvc1' }), expect.objectContaining({ codec_name: 'aac', channels: 2 })]);

    // One that can't play it (or doesn't say) gets the converted copy, and the job says so.
    const none = await waitReady((await post({ itemId: hevcId, quality: 'original' })).key);
    expect(none.madeAs).toBe('high');
    expect(new Set([job.key, other.key, none.key]).size).toBe(3);
    expect(probeStreams(path.join(env.ctx.offline.dir(), `${none.key}.mp4`)).map((s) => s.codec_name)).toEqual(['h264', 'aac']);
  }, 90_000);

  it('tells the picker what each quality would make, close to the real size, and starts nothing', async () => {
    const before = fs.readdirSync(env.ctx.offline.dir()).length;
    const ask = async (device: OfflineDevice, cookie = env.cookie) =>
      (await env.app.inject({ method: 'POST', url: '/api/offline/plan', headers: { cookie }, payload: { itemIds: [hevcId, 99_999], device } })).json<OfflinePlan[]>();
    const [p, ...rest] = await ask(IPAD);
    expect(rest).toEqual([]); // the unknown one is left out
    expect(p).toMatchObject({ itemId: hevcId, original: { kept: true, convertsAudio: false, why: null } });
    const made = await waitReady((await post({ itemId: hevcId, quality: 'original', device: IPAD })).key);
    expect(Math.abs(p!.sizes.original - made.size!) / made.size!).toBeLessThan(0.1);
    expect((await ask({ ...IPAD, hevcTenBit: false }))[0]!.original).toMatchObject({ kept: false, why: 'device' });
    expect(await ask(IPAD, otherCookie)).toEqual([]);
    expect(fs.readdirSync(env.ctx.offline.dir()).length).toBe(before);
  }, 90_000);

  it('answers for several copies at once, leaving out ones it doesn’t know', async () => {
    const a = await post({ itemId: hevcId, quality: 'original', device: IPAD });
    const b = await post({ itemId, quality: 'standard' });
    const list = async (cookie: string) => (await env.app.inject({ method: 'GET', url: `/api/offline?keys=${a.key},${'0'.repeat(20)},${b.key},nonsense`, headers: { cookie } })).json<OfflineJob[]>().map((j) => j.key);
    expect(await list(env.cookie)).toEqual([a.key, b.key]);
    expect(await list(otherCookie)).toEqual([]);
  }, 90_000);

  it('a copy that only needs repackaging doesn’t wait behind a conversion', async () => {
    // As if a long conversion were running.
    const offline = env.ctx.offline as unknown as { running: Record<'convert' | 'repackage', string | null>; pump(): void };
    offline.running.convert = 'busy';
    try {
      const queued = await post({ itemId: convertId, quality: 'high' });
      const quick = await post({ itemId: hevcId, quality: 'original', device: { ...IPAD, audio: ['mp3'] } });
      expect((await waitReady(quick.key)).state).toBe('ready');
      expect(env.ctx.offline.list({ id: env.adminId } as never, [queued.key])[0]!.state).toBe('queued');
      offline.running.convert = null;
      offline.pump();
      expect((await waitReady(queued.key)).state).toBe('ready');
    } finally {
      offline.running.convert = null;
    }
  }, 90_000);

  it('each quality is its own copy, kept from people who can’t see the film', async () => {
    const res = await env.app.inject({ method: 'POST', url: '/api/offline', headers: { cookie: env.cookie }, payload: { itemId, quality: 'saver' } });
    expect(res.statusCode, res.body).toBe(200);
    const job = await waitReady(res.json<OfflineJob>().key);
    expect(job.state, job.error ?? '').toBe('ready');

    const denied = await env.app.inject({ method: 'POST', url: '/api/offline', headers: { cookie: otherCookie }, payload: { itemId, quality: 'saver' } });
    expect(denied.statusCode).toBe(404);
    const file = await env.app.inject({ method: 'GET', url: job.url!, headers: { cookie: otherCookie } });
    expect(file.statusCode).toBe(404);
  }, 90_000);
});
