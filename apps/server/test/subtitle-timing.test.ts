import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHROME_DESKTOP_PROFILE, type PlaybackSession } from '@opex/shared';
import { loadConfig } from '../src/config';
import { items, mediaFiles, mediaStreams, subtitleTiming } from '../src/db/schema';
import { agree } from '../src/services/seriesSubtitleSync';
import { setTiming, speedForFps, subKey, timingsFor } from '../src/services/subtitleTiming';
import { startFakeTmdb, type FakeTmdb } from './fake-tmdb';
import { createTestEnv, type TestEnv } from './helpers';

const cfg = loadConfig();
const hasFfmpeg = spawnSync(cfg.ffmpegPath, ['-version']).status === 0;

describe('subtitle timing helpers', () => {
  it('maps the frame rates that drift to a speed, and leaves the rest alone', () => {
    expect(speedForFps(25, 24000 / 1001)).toBeCloseTo(1.042708, 5);
    expect(speedForFps(24000 / 1001, 25)).toBeCloseTo(0.95904, 5);
    expect(speedForFps(23.976, 23.976)).toBe(1);
    // 29.97/30 cues are in seconds: nothing to correct against 24/25 fps video.
    expect(speedForFps(29.97, 25)).toBe(1);
    expect(speedForFps(30, 30000 / 1001)).toBeCloseTo(1.001, 5);
    expect(speedForFps(null, 25)).toBe(1);
  });

  it('keys a subtitle file by name and an embedded track by index', () => {
    expect(subKey({ idx: -1, externalPath: '/m/Film/Film.en.srt' })).toBe('file:Film.en.srt');
    expect(subKey({ idx: 3, externalPath: null })).toBe('idx:3');
  });

  it('trusts two samples only when they agree', () => {
    const m = (offsetS: number, speed = 1) => ({ matched: true, offsetS, speed, confidence: 0.6 });
    expect(agree(m(1.2), m(1.5))).toBe(true);
    expect(agree(m(1.2), m(2))).toBe(false);
    expect(agree(m(0, 1.0427), m(0))).toBe(false);
    expect(agree({ ...m(1), matched: false }, m(1))).toBe(false);
  });
});

describe.skipIf(!hasFfmpeg)('subtitle timing with the file', () => {
  let env: TestEnv;
  let tmdb: FakeTmdb;
  let itemId: number;
  let fileId: number;

  beforeAll(async () => {
    tmdb = await startFakeTmdb();
    env = await createTestEnv({ tmdbApiBase: tmdb.apiBase, tmdbImageBase: tmdb.imageBase, ffmpegPath: cfg.ffmpegPath, ffprobePath: cfg.ffprobePath });
    env.ctx.settings.setTmdbKey('good-key');
    env.ctx.settings.update({ trickplay: false });
    env.ctx.library.registerJobs();
    env.ctx.jobs.start();
    const file = path.join(env.dir, 'media', 'Movies', 'Timing Test (2020)', 'Timing Test (2020).mkv');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const r = spawnSync(cfg.ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=24:d=6',
      '-f', 'lavfi', '-i', 'sine=f=440:d=6',
      '-c:v', 'libx264', '-preset', 'veryfast', '-c:a', 'aac', file,
    ]);
    expect(r.status).toBe(0);
    fs.writeFileSync(file.replace(/\.mkv$/, '.en.srt'), '1\n00:00:01,000 --> 00:00:03,000\nHello\n\n');
    const lib = await env.app.inject({ method: 'POST', url: '/api/libraries', headers: { cookie: env.cookie }, payload: { name: 'Films', type: 'movies', paths: [path.dirname(path.dirname(file))] } });
    expect(lib.statusCode, lib.body).toBe(201);
    const t0 = Date.now();
    for (;;) {
      const c = env.ctx.jobs.counts();
      const movie = env.ctx.db.select().from(items).where(eq(items.kind, 'movie')).get();
      if (movie && c.queued === 0 && c.running === 0) {
        itemId = movie.id;
        break;
      }
      if (Date.now() - t0 > 60_000) throw new Error('scan did not finish');
      await new Promise((res) => setTimeout(res, 100));
    }
    fileId = env.ctx.db.select().from(mediaFiles).where(eq(mediaFiles.itemId, itemId)).get()!.id;
  }, 90_000);

  afterAll(async () => {
    await env.ctx.jobs.stop();
    await env.close();
    await tmdb.close();
  });

  const create = async () => {
    const res = await env.app.inject({ method: 'POST', url: '/api/playback/sessions', headers: { cookie: env.cookie }, payload: { itemId, profile: CHROME_DESKTOP_PROFILE, quality: 'original' } });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<PlaybackSession>();
  };

  it('keeps a subtitle’s delay and speed with the file, for the next session', async () => {
    const s1 = await create();
    expect(s1.videoFps).toBeCloseTo(24, 1);
    expect(s1.subtitleTimings).toEqual({});
    const sub = s1.subtitleTracks.find((t) => t.external)!;
    expect(sub).toBeTruthy();
    const put = await env.app.inject({
      method: 'PUT',
      url: `/api/playback/sessions/${s1.sessionId}/subtitle-timing`,
      headers: { cookie: env.cookie },
      payload: { streamId: sub.streamId, offsetS: 1.25, speed: 25 / 24 },
    });
    expect(put.statusCode, put.body).toBe(200);
    const s2 = await create();
    expect(s2.subtitleTimings?.[String(sub.streamId)]).toMatchObject({ offsetS: 1.25, source: 'manual' });
    expect(s2.subtitleTimings?.[String(sub.streamId)]!.speed).toBeCloseTo(25 / 24, 5);
  });

  it('survives a re-probe that gives the subtitle a new stream id', () => {
    const st = env.ctx.db.select().from(mediaStreams).where(eq(mediaStreams.fileId, fileId)).all().find((s) => s.type === 'subtitle')!;
    const moved = { ...st, id: st.id + 1000 };
    expect(timingsFor(env.ctx, fileId, [moved])[moved.id]).toMatchObject({ offsetS: 1.25 });
  });

  it('back to as-timed clears the stored row', () => {
    const st = env.ctx.db.select().from(mediaStreams).where(eq(mediaStreams.fileId, fileId)).all().find((s) => s.type === 'subtitle')!;
    setTiming(env.ctx, fileId, st, { offsetS: 0, speed: 1, source: 'manual' });
    expect(env.ctx.db.select().from(subtitleTiming).where(eq(subtitleTiming.fileId, fileId)).all()).toHaveLength(0);
  });

  it('queues "Sync all subtitles" for a title, and says where it has got to and what it did', async () => {
    const before = await env.app.inject({ method: 'GET', url: `/api/items/${itemId}/subtitles/sync`, headers: { cookie: env.cookie } });
    expect(before.statusCode).toBe(200);
    expect(before.json()).toBeNull();

    const res = await env.app.inject({ method: 'POST', url: `/api/items/${itemId}/subtitles/sync`, headers: { cookie: env.cookie } });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ files: 1, status: { files: 1 } });
    expect(['queued', 'running', 'done']).toContain(res.json().status.state);

    const t0 = Date.now();
    let after = await env.app.inject({ method: 'GET', url: `/api/items/${itemId}/subtitles/sync`, headers: { cookie: env.cookie } });
    while (after.json()?.state !== 'done' && Date.now() - t0 < 20_000) {
      await new Promise((r) => setTimeout(r, 100));
      after = await env.app.inject({ method: 'GET', url: `/api/items/${itemId}/subtitles/sync`, headers: { cookie: env.cookie } });
    }
    // The test film is too short to sample: looked at, and skipped.
    expect(after.json()).toMatchObject({ state: 'done', files: 1, filesDone: 1, checked: 0, synced: 0, skipped: 1 });
    expect(after.json().finishedAt).toBeGreaterThan(0);
  });

  it('lists how many subtitles on a file have stored timing', async () => {
    const st = env.ctx.db.select().from(mediaStreams).where(eq(mediaStreams.fileId, fileId)).all().find((s) => s.type === 'subtitle')!;
    setTiming(env.ctx, fileId, st, { offsetS: 0, speed: 25 / 24, source: 'download', subFps: 25 });
    const res = await env.app.inject({ method: 'GET', url: `/api/items/${itemId}/subtitles`, headers: { cookie: env.cookie } });
    expect(res.json().files[0]).toMatchObject({ timed: 1, drifting: 1 });
  });
});
