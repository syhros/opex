import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHROME_DESKTOP_PROFILE } from '@opex/shared';
import { loadConfig } from '../src/config';
import { items, libraries, mediaFiles } from '../src/db/schema';
import { startFakeTmdb, type FakeTmdb } from './fake-tmdb';
import { createTestEnv, type TestEnv } from './helpers';

const cfg = loadConfig();
const hasFfmpeg = spawnSync(cfg.ffmpegPath, ['-version']).status === 0;
// A profile without H.264 forces a transcode, so every session takes a slot.
const TRANSCODE_PROFILE = { ...CHROME_DESKTOP_PROFILE, videoCodecs: ['vp9' as const] };

describe.skipIf(!hasFfmpeg)('playback sessions: transcode slots', () => {
  let env: TestEnv;
  let tmdb: FakeTmdb;
  let itemId: number;

  beforeAll(async () => {
    tmdb = await startFakeTmdb();
    env = await createTestEnv({ tmdbApiBase: tmdb.apiBase, tmdbImageBase: tmdb.imageBase, ffmpegPath: cfg.ffmpegPath, ffprobePath: cfg.ffprobePath });
    env.ctx.settings.setTmdbKey('good-key');
    env.ctx.settings.update({ trickplay: false, maxTranscodes: 1 });
    env.ctx.library.registerJobs();
    env.ctx.jobs.start();
    const file = path.join(env.dir, 'media', 'Movies', 'Slot Test (2020)', 'Slot Test (2020).mkv');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const r = spawnSync(cfg.ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=24:d=20',
      '-f', 'lavfi', '-i', 'sine=f=440:d=20',
      '-c:v', 'libx264', '-preset', 'veryfast', '-g', '48', '-c:a', 'aac', file,
    ]);
    expect(r.status).toBe(0);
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
  }, 90_000);

  afterAll(async () => {
    await env.ctx.jobs.stop();
    await env.close();
    await tmdb.close();
  });

  const create = (deviceId: string) =>
    env.app.inject({
      method: 'POST',
      url: '/api/playback/sessions',
      headers: { cookie: env.cookie },
      payload: { itemId, profile: TRANSCODE_PROFILE, quality: 'original', deviceId },
    });
  const get = (sid: string) => env.app.inject({ method: 'GET', url: `/api/playback/sessions/${sid}`, headers: { cookie: env.cookie } });

  it('a new session from the same device replaces its old one instead of hitting the slot limit', async () => {
    const a = await create('phone');
    expect(a.statusCode, a.body).toBe(200);
    expect(a.json().mode).toBe('transcode');
    // Same device again (a track switch, or the PWA reopened after being killed): not "slots busy".
    const b = await create('phone');
    expect(b.statusCode, b.body).toBe(200);
    expect((await get(a.json().sessionId)).statusCode).toBe(404);
    expect((await get(b.json().sessionId)).statusCode).toBe(200);
    expect(env.ctx.playback.activeTranscodes()).toBe(1);
  });

  it('another device still respects the limit', async () => {
    const c = await create('laptop');
    expect(c.statusCode).toBe(503);
    expect(c.json().error).toBe('transcode_limit');
  });

  it('a player that went away without stopping frees its slot after two minutes', async () => {
    const [s] = [...(env.ctx.playback as unknown as { sessions: Map<string, { lastActivity: number; transcoder?: { stopProcess(): void; lastRequestAt: number } }> }).sessions.values()];
    s!.transcoder?.stopProcess();
    // Still pinging (paused, or a slow network): it keeps its slot.
    expect(env.ctx.playback.activeTranscodes(undefined, Date.now() + 60_000)).toBe(1);
    // Two minutes of silence: the tab is gone.
    s!.lastActivity -= 3 * 60_000;
    if (s!.transcoder) s!.transcoder.lastRequestAt -= 3 * 60_000;
    expect(env.ctx.playback.activeTranscodes()).toBe(0);
    const d = await create('laptop');
    expect(d.statusCode, d.body).toBe(200);
  });
});

describe('playback sessions: files must be inside their library', () => {
  let env: TestEnv;
  let libraryId: number;
  beforeAll(async () => {
    env = await createTestEnv();
    const root = path.join(env.dir, 'lib');
    fs.mkdirSync(root, { recursive: true });
    libraryId = env.ctx.db.insert(libraries).values({ name: 'Films', type: 'movies', paths: [root] }).returning().get().id;
  });
  afterAll(() => env.close());

  const sessionFor = async (filePath: string) => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    if (!fs.existsSync(filePath)) fs.writeFileSync(filePath, 'not really a film');
    const item = env.ctx.db.insert(items).values({ libraryId, kind: 'movie', title: 'X', sortTitle: 'X' }).returning().get();
    env.ctx.db.insert(mediaFiles).values({ libraryId, itemId: item.id, path: filePath, size: 17, mtime: 1, probeState: 'done', duration: 10 }).run();
    return env.app.inject({ method: 'POST', url: '/api/playback/sessions', headers: { cookie: env.cookie }, payload: { itemId: item.id, profile: CHROME_DESKTOP_PROFILE } });
  };

  it('refuses a file outside the library folders', async () => {
    const res = await sessionFor(path.join(env.dir, 'elsewhere', 'film.mkv'));
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('forbidden_path');
  });

  it('refuses a file reached through a link that leads out of the library', async () => {
    const outside = path.join(env.dir, 'outside');
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, 'film.mkv'), 'x');
    const link = path.join(env.dir, 'lib', 'linked');
    // A directory junction needs no special rights on Windows; elsewhere it's a plain symlink.
    fs.symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
    const res = await sessionFor(path.join(link, 'film.mkv'));
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('forbidden_path');
  });
});

describe('playback sessions: which copy plays', () => {
  let env: TestEnv;
  let libraryId: number;
  let root: string;
  beforeAll(async () => {
    env = await createTestEnv();
    root = path.join(env.dir, 'lib');
    fs.mkdirSync(root, { recursive: true });
    libraryId = env.ctx.db.insert(libraries).values({ name: 'Films', type: 'movies', paths: [root] }).returning().get().id;
  });
  afterAll(() => env.close());

  const copy = (itemId: number, name: string, size: number, probeState: 'done' | 'failed' | 'pending') => {
    const p = path.join(root, name);
    fs.writeFileSync(p, 'x');
    return env.ctx.db.insert(mediaFiles).values({ libraryId, itemId, path: p, size, mtime: 1, probeState, duration: probeState === 'done' ? 10 : null }).returning().get();
  };

  it('skips a bigger copy that could not be read (an unfinished download) and plays the good one', async () => {
    const item = env.ctx.db.insert(items).values({ libraryId, kind: 'movie', title: 'Two Copies', sortTitle: 'Two Copies' }).returning().get();
    const good = copy(item.id, 'good.mkv', 400, 'done');
    copy(item.id, 'zeroed.mkv', 800, 'failed');
    copy(item.id, 'new.mkv', 900, 'pending');
    expect(env.ctx.playback.pickFile(item).id).toBe(good.id);
    const res = await env.app.inject({ method: 'POST', url: '/api/playback/sessions', headers: { cookie: env.cookie }, payload: { itemId: item.id, profile: CHROME_DESKTOP_PROFILE } });
    expect(res.statusCode, res.body).toBe(200);
  });

  it('prefers a whole copy over a bigger-looking one that was cut short', () => {
    const item = env.ctx.db.insert(items).values({ libraryId, kind: 'movie', title: 'Cut Short', sortTitle: 'Cut Short' }).returning().get();
    const p = (n: string) => path.join(root, n);
    fs.writeFileSync(p('whole.mkv'), 'x');
    fs.writeFileSync(p('cut.mkv'), 'x');
    // 54 minutes in 3.5 MB (the header survived, the picture didn't) vs a whole 400 MB copy.
    const cut = env.ctx.db.insert(mediaFiles).values({ libraryId, itemId: item.id, path: p('cut.mkv'), size: 3_502_864, mtime: 1, probeState: 'done', duration: 3230 }).returning().get();
    expect(env.ctx.playback.pickFile(item).id).toBe(cut.id);
    const whole = env.ctx.db.insert(mediaFiles).values({ libraryId, itemId: item.id, path: p('whole.mkv'), size: 3_000_000, mtime: 1, probeState: 'done', duration: 60 }).returning().get();
    expect(env.ctx.playback.pickFile(item).id).toBe(whole.id);
  });

  it('still says "not analysed yet" when no copy has been read', () => {
    const item = env.ctx.db.insert(items).values({ libraryId, kind: 'movie', title: 'Pending', sortTitle: 'Pending' }).returning().get();
    copy(item.id, 'pending.mkv', 100, 'pending');
    expect(() => env.ctx.playback.pickFile(item)).toThrow(/not been analysed/);
  });

  it('an explicit copy is still honoured', () => {
    const item = env.ctx.db.insert(items).values({ libraryId, kind: 'movie', title: 'Chosen', sortTitle: 'Chosen' }).returning().get();
    const bad = copy(item.id, 'chosen-bad.mkv', 100, 'failed');
    copy(item.id, 'chosen-good.mkv', 50, 'done');
    expect(() => env.ctx.playback.pickFile(item, bad.id)).toThrow(/not been analysed|could not be read/);
  });
});
