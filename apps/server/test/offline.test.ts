import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { eq, like } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OfflineJob, ProbedFile, ProbedStream } from '@opex/shared';
import { loadConfig } from '../src/config';
import { hashPassword } from '../src/auth/auth';
import { mediaFiles, mediaStreams, users } from '../src/db/schema';
import { setTiming } from '../src/services/subtitleTiming';
import { retimeVtt } from '../src/playback/subtitles';
import { planCopy, shortCopy } from '../src/offline/service';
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

describe.skipIf(!hasFfmpeg)('offline copies', () => {
  let env: TestEnv;
  let tmdb: FakeTmdb;
  let itemId: number;
  let convertId: number;
  let damagedId: number;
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
    const lib = await env.app.inject({ method: 'POST', url: '/api/libraries', headers: { cookie: env.cookie }, payload: { name: 'Films', type: 'movies', paths: [path.dirname(dir)] } });
    expect(lib.statusCode, lib.body).toBe(201);
    const t0 = Date.now();
    for (;;) {
      const c = env.ctx.jobs.counts();
      const offline = env.ctx.db.select().from(mediaFiles).where(like(mediaFiles.path, '%Offline Test%')).get();
      const convert = env.ctx.db.select().from(mediaFiles).where(like(mediaFiles.path, '%Convert Test%')).get();
      const broken = env.ctx.db.select().from(mediaFiles).where(like(mediaFiles.path, '%Damaged Test%')).get();
      if (offline?.itemId && convert?.itemId && broken?.itemId && offline.probeState === 'done' && convert.probeState === 'done' && broken.probeState === 'done' && c.queued === 0 && c.running === 0) {
        itemId = offline.itemId;
        convertId = convert.itemId;
        damagedId = broken.itemId;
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
    const job = await waitReady(res.json<OfflineJob>().key);
    expect(job.state).toBe('failed');
    expect(job.error).toMatch(/^Only the first \d of 3 minutes could be copied/);
    expect(fs.readdirSync(env.ctx.offline.dir()).filter((f) => f.startsWith(job.key))).toEqual([]);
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
