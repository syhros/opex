import fs from 'node:fs';
import path from 'node:path';
import type { DashboardResponse, FsBrowseResponse, JobInfo, Library, LogEntry, MatchCandidate, SettingsResponse, SetupStatus } from '@opex/shared';
import { eq } from 'drizzle-orm';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authSessions, items, users } from '../src/db/schema';
import { TmdbClient, TokenBucket } from '../src/metadata/tmdb';
import { snapWidth } from '../src/routes/images';
import { startFakeTmdb, type FakeTmdb } from './fake-tmdb';
import { createTestEnv, type TestEnv } from './helpers';

let tmdb: FakeTmdb;
beforeAll(async () => {
  tmdb = await startFakeTmdb();
});
afterAll(async () => {
  await tmdb.close();
});

const cookieFrom = (setCookie: string | string[] | undefined) => {
  const raw = Array.isArray(setCookie) ? setCookie[0]! : setCookie!;
  return raw.split(';')[0]!;
};

describe('setup code', () => {
  let env: TestEnv;
  beforeAll(async () => {
    env = await createTestEnv();
    env.ctx.db.delete(authSessions).run();
    env.ctx.db.delete(users).run();
    env.ctx.settings.setSetupComplete(false);
  });
  afterAll(async () => {
    await env.close();
  });

  it('needs the code from the log to create the admin from another device', async () => {
    const { app } = env;
    const lan = { remoteAddress: '192.168.1.50' };
    const status = (o: object = {}) => app.inject({ method: 'GET', url: '/api/setup/status', ...o }).then((r) => r.json<SetupStatus>());
    expect((await status(lan)).setupCodeRequired).toBe(true);
    expect((await status()).setupCodeRequired).toBe(false);
    // Through a proxy on the same machine (tailscale serve, nginx) it still counts as remote.
    expect((await status({ headers: { 'x-forwarded-for': '100.64.0.9' } })).setupCodeRequired).toBe(true);
    expect((await status({ headers: { 'tailscale-user-login': 'someone@example.com' } })).setupCodeRequired).toBe(true);

    const create = (setupCode?: string) =>
      app.inject({ method: 'POST', url: '/api/setup/admin', ...lan, payload: { username: 'owner', password: 'correct horse battery', setupCode } });
    expect((await create()).statusCode).toBe(403);
    expect((await create('AAAA-BBBB-CCCC')).json()).toMatchObject({ error: 'setup_code' });

    const file = path.join(env.ctx.config.dataDir, 'setup-code.txt');
    const code = fs.readFileSync(file, 'utf8').trim();
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    // Typed loosely: lower case, no dashes.
    const ok = await create(code.toLowerCase().replace(/-/g, ''));
    expect(ok.statusCode).toBe(201);
    expect(fs.existsSync(file)).toBe(false);
    expect((await status(lan)).setupCodeRequired).toBe(false);
  });
});

describe('setup wizard', () => {
  let env: TestEnv;
  beforeAll(async () => {
    env = await createTestEnv({ tmdbApiBase: tmdb.apiBase, tmdbImageBase: tmdb.imageBase });
    // Start from a pristine server: no users, setup not complete.
    env.ctx.db.delete(authSessions).run();
    env.ctx.db.delete(users).run();
    env.ctx.settings.setSetupComplete(false);
    fs.mkdirSync(path.join(env.dir, 'media', 'Movies'), { recursive: true });
  });
  afterAll(async () => {
    await env.close();
  });

  it('walks through every step', async () => {
    const { app } = env;
    const status = async () => (await app.inject({ method: 'GET', url: '/api/setup/status' })).json<SetupStatus>();
    expect(await status()).toEqual({ complete: false, hasAdmin: false, hasTmdbKey: false, libraryCount: 0, step: 'admin', setupCodeRequired: false });

    // Admin-only steps need the admin first.
    expect((await app.inject({ method: 'POST', url: '/api/setup/tmdb', payload: { apiKey: 'x' } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/setup/hw' })).statusCode).toBe(401);

    const bad = await app.inject({ method: 'POST', url: '/api/setup/admin', payload: { username: 'a', password: 'short' } });
    expect(bad.statusCode).toBe(400);
    const created = await app.inject({ method: 'POST', url: '/api/setup/admin', payload: { username: 'owner', password: 'correct horse battery' } });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ username: 'owner', isAdmin: true });
    const cookie = cookieFrom(created.headers['set-cookie']);
    const hash = env.ctx.db.select().from(users).get()!.passwordHash!;
    expect(hash.startsWith('$argon2id$')).toBe(true);
    const again = await app.inject({ method: 'POST', url: '/api/setup/admin', payload: { username: 'second', password: 'correct horse battery' } });
    expect(again.statusCode).toBe(403);
    expect((await status()).step).toBe('tmdb');

    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    expect(me.json()).toMatchObject({ username: 'owner' });

    const hw = await app.inject({ method: 'GET', url: '/api/setup/hw', headers: { cookie } });
    expect(hw.statusCode).toBe(200);
    expect(hw.json()).toHaveProperty('nvenc');
    expect((await app.inject({ method: 'POST', url: '/api/setup/benchmark', headers: { cookie } })).statusCode).toBe(200);

    const wrongKey = await app.inject({ method: 'POST', url: '/api/setup/tmdb', headers: { cookie }, payload: { apiKey: 'nope' } });
    expect(wrongKey.statusCode).toBe(400);
    expect(wrongKey.json().error).toBe('invalid_tmdb_key');
    const goodKey = await app.inject({ method: 'POST', url: '/api/setup/tmdb', headers: { cookie }, payload: { apiKey: 'eyJgood.token' } });
    expect(goodKey.statusCode).toBe(200);
    expect(goodKey.json<SetupStatus>()).toMatchObject({ hasTmdbKey: true, step: 'libraries' });

    const outside = await app.inject({
      method: 'POST',
      url: '/api/setup/libraries',
      headers: { cookie },
      payload: { name: 'Films', type: 'movies', paths: [path.resolve(env.dir, '..')] },
    });
    expect(outside.statusCode).toBe(400);
    expect(outside.json().error).toBe('path_outside_roots');
    const libs = await app.inject({
      method: 'POST',
      url: '/api/setup/libraries',
      headers: { cookie },
      payload: { libraries: [{ name: 'Films', type: 'movies', paths: [path.join(env.dir, 'media', 'Movies')] }] },
    });
    expect(libs.statusCode).toBe(201);
    expect(libs.json<Library[]>()).toHaveLength(1);
    expect((await status()).step).toBe('transcoding');

    const tr = await app.inject({
      method: 'POST',
      url: '/api/setup/transcoding',
      headers: { cookie },
      payload: { hardwareAcceleration: false, maxTranscodes: 2, toneMapping: 'hable', defaultRemoteQuality: '8' },
    });
    expect(tr.statusCode, tr.body).toBe(200);
    expect(tr.json<SettingsResponse>()).toMatchObject({ hardwareAcceleration: false, maxTranscodes: 2, toneMapping: 'hable', tmdbApiKeySet: true });
    expect(tr.json()).not.toHaveProperty('tmdbApiKey');
    expect((await status()).step).toBe('scan');

    const done = await app.inject({ method: 'POST', url: '/api/setup/complete', headers: { cookie } });
    expect(done.json<SetupStatus>()).toMatchObject({ complete: true, step: 'done' });
    expect(env.ctx.jobs.pendingOfType('scan')).toBe(1);

    // Everything but status is closed now.
    for (const [method, url] of [
      ['POST', '/api/setup/admin'],
      ['POST', '/api/setup/tmdb'],
      ['POST', '/api/setup/libraries'],
      ['POST', '/api/setup/transcoding'],
      ['POST', '/api/setup/complete'],
      ['GET', '/api/setup/hw'],
      ['POST', '/api/setup/benchmark'],
    ] as const) {
      const r = await app.inject({ method, url, headers: { cookie }, payload: method === 'POST' ? {} : undefined });
      expect(r.statusCode, url).toBe(403);
    }
    expect((await status()).complete).toBe(true);
  });
});

describe('libraries, admin and metadata routes', () => {
  let env: TestEnv;
  let userCookie: string;
  beforeAll(async () => {
    env = await createTestEnv({ tmdbApiBase: tmdb.apiBase, tmdbImageBase: tmdb.imageBase });
    env.ctx.settings.setTmdbKey('good-key');
    fs.mkdirSync(path.join(env.dir, 'media', 'Movies', 'Orbit (2022)'), { recursive: true });
    fs.mkdirSync(path.join(env.dir, 'media', 'TV'), { recursive: true });
    const u = env.ctx.db.insert(users).values({ username: 'viewer', passwordHash: null, isAdmin: false }).returning().get();
    userCookie = `opex_session=${env.ctx.auth.createSession(u.id, 'vitest').token}`;
  });
  afterAll(async () => {
    await env.close();
  });
  const inject = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown, cookie = env.cookie) =>
    env.app.inject({ method, url, headers: { cookie }, payload: payload as never });

  it('creates, lists, updates, scans and deletes libraries', async () => {
    const created = await inject('POST', '/api/libraries', { name: 'Films', type: 'movies', paths: [path.join(env.dir, 'media', 'Movies')] });
    expect(created.statusCode, created.body).toBe(201);
    const lib = created.json<Library>();
    expect(lib).toMatchObject({ name: 'Films', type: 'movies', itemCount: 0 });
    expect((await inject('POST', '/api/libraries', { name: 'x', type: 'movies', paths: [path.join(env.dir, 'nope')] })).json().error).toBe('path_not_found');
    expect((await inject('POST', '/api/libraries', { name: 'x', type: 'movies', paths: ['C:\\Windows'] })).statusCode).toBe(400);
    expect((await inject('POST', '/api/libraries', { name: 'x', type: 'movies', paths: [path.join(env.dir, 'media', 'TV')] }, userCookie)).statusCode).toBe(403);

    const list = await inject('GET', '/api/libraries', undefined, userCookie);
    expect(list.json<Library[]>().map((l) => l.name)).toEqual(['Films']);
    const patched = await inject('PATCH', `/api/libraries/${lib.id}`, { name: 'Movies' });
    expect(patched.json<Library>().name).toBe('Movies');
    const scan = await inject('POST', `/api/libraries/${lib.id}/scan`, { mode: 'full' });
    expect(scan.json()).toMatchObject({ libraryId: lib.id, mode: 'full' });
    expect((await inject('POST', '/api/libraries/9999/scan', {})).statusCode).toBe(404);
    expect((await inject('DELETE', `/api/libraries/${lib.id}`)).json()).toEqual({ ok: true });
    expect((await inject('GET', '/api/libraries')).json()).toEqual([]);
  });

  it('browses folders only inside the media roots', async () => {
    const roots = await inject('GET', '/api/fs/browse');
    expect(roots.json<FsBrowseResponse>()).toMatchObject({ path: null, parent: null, roots: [path.resolve(env.dir)] });
    const media = await inject('GET', `/api/fs/browse?path=${encodeURIComponent(path.join(env.dir, 'media'))}`);
    const body = media.json<FsBrowseResponse>();
    expect(body.entries.map((e) => e.name)).toEqual(['Movies', 'TV']);
    expect(body.parent).toBe(path.resolve(env.dir));
    const traversal = await inject('GET', `/api/fs/browse?path=${encodeURIComponent(path.join(env.dir, 'media', '..', '..'))}`);
    expect(traversal.statusCode).toBe(403);
    expect((await inject('GET', '/api/fs/browse', undefined, userCookie)).statusCode).toBe(403);
  });

  it('serves the dashboard, jobs, logs and streams', async () => {
    const dash = await inject('GET', '/api/admin/dashboard');
    expect(dash.statusCode).toBe(200);
    const d = dash.json<DashboardResponse>();
    expect(d.library).toEqual({ movies: 0, shows: 0, episodes: 0, files: 0, unmatched: 0 });
    expect(d.cache.limitBytes).toBe(50 * 1024 ** 3);
    expect(d).toHaveProperty('hw.nvenc');
    expect(Array.isArray(d.jobs.recent)).toBe(true);
    expect(Array.isArray(d.jobs.types)).toBe(true);
    expect(Array.isArray(d.jobs.active)).toBe(true);
    expect((await inject('GET', '/api/admin/jobs?status=queued&order=next')).statusCode).toBe(200);
    const jobs = await inject('GET', '/api/admin/jobs?limit=5');
    expect(jobs.json<JobInfo[]>().length).toBeLessThanOrEqual(5);
    env.ctx.log.warn({ marker: 'needle-123' }, 'a warning for the log viewer');
    const logs = await inject('GET', '/api/admin/logs?level=warn&q=needle-123');
    expect(logs.json<LogEntry[]>()[0]).toMatchObject({ level: 'warn', msg: 'a warning for the log viewer' });
    expect((await inject('GET', '/api/admin/streams')).json()).toEqual([]);
    expect((await inject('DELETE', '/api/admin/streams/nope')).statusCode).toBe(404);
    expect((await inject('GET', '/api/admin/dashboard', undefined, userCookie)).statusCode).toBe(403);
    expect((await inject('GET', '/api/admin/hw')).json()).toHaveProperty('ffmpegPath');
    expect((await inject('POST', '/api/admin/hw/benchmark')).statusCode).toBe(200);
  });

  it('reads and writes settings without exposing the TMDB key', async () => {
    const get = await inject('GET', '/api/settings');
    expect(get.json<SettingsResponse>()).toMatchObject({ metadataRegion: 'GB', tmdbApiKeySet: true });
    expect(JSON.stringify(get.json())).not.toContain('good-key');
    const put = await inject('PUT', '/api/settings', { scanTime: '04:30', maxTranscodes: 4, tmdbApiKey: 'new-secret' });
    expect(put.json<SettingsResponse>()).toMatchObject({ scanTime: '04:30', maxTranscodes: 4, tmdbApiKeySet: true });
    expect(put.body).not.toContain('new-secret');
    expect(env.ctx.settings.tmdbKey()).toBe('new-secret');
    expect((await inject('PUT', '/api/settings', { scanTime: '4pm' })).statusCode).toBe(400);
    expect((await inject('GET', '/api/settings', undefined, userCookie)).statusCode).toBe(403);
    env.ctx.settings.setTmdbKey('good-key');
  });

  it('exports a backup tar with a consistent DB snapshot and settings', async () => {
    const res = await inject('GET', '/api/admin/backup');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/x-tar');
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="opex-backup-.*\.tar"/);
    const buf = res.rawPayload;
    const name = (off: number) => buf.subarray(off, off + 100).toString('utf8').replace(/\0.*$/s, '');
    const size = (off: number) => Number.parseInt(buf.subarray(off + 124, off + 136).toString('ascii').replace(/\0.*$/s, ''), 8);
    expect(name(0)).toBe('opex.db');
    expect(buf.subarray(512, 528).toString('ascii')).toBe('SQLite format 3\0');
    const next = 512 + Math.ceil(size(0) / 512) * 512;
    expect(name(next)).toBe('settings.json');
    const json = JSON.parse(buf.subarray(next + 512, next + 512 + size(next)).toString('utf8')) as Record<string, unknown>;
    expect(json).toHaveProperty('settings.metadataRegion', 'GB');
    expect(JSON.stringify(json)).not.toContain('good-key');
    expect(buf.length % 512).toBe(0);
  });

  it('searches TMDB, matches with a lock, edits fields and picks artwork', async () => {
    const lib = env.ctx.db
      .insert((await import('../src/db/schema')).libraries)
      .values({ name: 'Films', type: 'movies', paths: [path.join(env.dir, 'media', 'Movies')] })
      .returning()
      .get();
    const item = env.ctx.db
      .insert(items)
      .values({ libraryId: lib.id, kind: 'movie', title: 'Orbit', sortTitle: 'Orbit', year: 2022, matchState: 'unmatched', hints: { title: 'Orbit', year: 2022 } })
      .returning()
      .get();
    const search = await inject('GET', `/api/items/${item.id}/match/search`);
    expect(search.statusCode, search.body).toBe(200);
    const candidates = search.json<MatchCandidate[]>();
    expect(candidates[0]).toMatchObject({ tmdbId: 900003, kind: 'movie', year: 2022 });
    expect(candidates[0]!.posterUrl).toContain('/w342/');
    // Free-text search without a year shows both candidates.
    const free = (await inject('GET', `/api/items/${item.id}/match/search?q=orbit`)).json<MatchCandidate[]>();
    expect(free.map((c) => c.tmdbId).sort()).toEqual([900003, 999001]);

    const match = await inject('POST', `/api/items/${item.id}/match`, { tmdbId: 900003, lock: true });
    expect(match.statusCode, match.body).toBe(200);
    let row = env.ctx.db.select().from(items).where(eq(items.id, item.id)).get()!;
    expect(row).toMatchObject({ tmdbId: 900003, matchState: 'locked', matchConfidence: 1, certification: '12A' });
    expect(match.json().item).toMatchObject({ id: item.id, title: 'Orbit' });

    const patch = await inject('PATCH', `/api/items/${item.id}`, { title: 'Orbit (Director’s Cut)', overview: 'Custom', lock: true });
    expect(patch.statusCode).toBe(200);
    // A refresh keeps hand-edited fields.
    await env.ctx.library.refreshItem(item.id);
    const { matchItem } = await import('../src/metadata/matcher');
    await matchItem(env.ctx, item.id, { mode: 'refresh' });
    row = env.ctx.db.select().from(items).where(eq(items.id, item.id)).get()!;
    expect(row).toMatchObject({ title: 'Orbit (Director’s Cut)', overview: 'Custom', tagline: 'Orbit: the tagline', matchState: 'locked' });

    const art = await inject('GET', `/api/items/${item.id}/artwork?type=poster`);
    expect(art.statusCode, art.body).toBe(200);
    const options = art.json<{ sourcePath: string; selected: boolean }[]>();
    expect(options.map((o) => [o.sourcePath, o.selected])).toEqual([
      ['/poster900003.jpg', true],
      ['/poster900003b.jpg', false],
    ]);
    const pick = await inject('PUT', `/api/items/${item.id}/artwork`, { type: 'poster', sourcePath: '/poster900003b.jpg' });
    expect(pick.statusCode, pick.body).toBe(200);
    expect(pick.json().image).toMatchObject({ width: 60, height: 90 });
    expect(pick.json().image.blurhash).toBeTruthy();
    expect((await inject('PUT', `/api/items/${item.id}/artwork`, { type: 'poster', sourcePath: '../../etc/passwd' })).statusCode).toBe(400);
    // A refresh keeps the picked poster.
    await matchItem(env.ctx, item.id, { mode: 'refresh' });
    const after = (await inject('GET', `/api/items/${item.id}/artwork?type=poster`)).json<{ sourcePath: string; selected: boolean }[]>();
    expect(after.find((o) => o.selected)?.sourcePath).toBe('/poster900003b.jpg');

    expect((await inject('POST', `/api/items/${item.id}/refresh`)).statusCode).toBe(202);
    expect((await inject('POST', `/api/libraries/${lib.id}/refresh`)).json()).toMatchObject({ ok: true, queued: 1 });
    expect((await inject('GET', `/api/items/${item.id}/match/search`, undefined, userCookie)).statusCode).toBe(403);
    expect((await inject('GET', '/api/files/12345/trickplay')).statusCode).toBe(404);
  });
});

describe('TMDB client', () => {
  const log = pino({ level: 'silent' });
  it('uses api_key for v3 keys and Bearer for v4 tokens', async () => {
    const v3 = new TmdbClient({ apiBase: tmdb.apiBase, imageBase: tmdb.imageBase, key: () => 'good-key', log });
    tmdb.requests.length = 0;
    await v3.movie(900001);
    expect(tmdb.requests[0]).toContain('api_key=good-key');
    const v4 = new TmdbClient({ apiBase: tmdb.apiBase, imageBase: tmdb.imageBase, key: () => 'eyJgood.token', log });
    tmdb.requests.length = 0;
    expect((await v4.movie(900001)).title).toBe('Big Buck Test');
    expect(tmdb.requests[0]).not.toContain('api_key');
    expect(await v4.validateKey('bad')).toBe(false);
  });

  it('retries 429 responses honouring Retry-After', async () => {
    const c = new TmdbClient({ apiBase: tmdb.apiBase, imageBase: tmdb.imageBase, key: () => 'good-key', log });
    tmdb.rateLimitNext = 1;
    const start = Date.now();
    const r = await c.searchMovie('Orbit', 2022);
    expect(r.results[0]!.id).toBe(900003);
    expect(Date.now() - start).toBeGreaterThanOrEqual(900);
  });

  it('rate limits with a token bucket', async () => {
    const bucket = new TokenBucket(5, 500);
    const start = Date.now();
    await Promise.all(Array.from({ length: 10 }, () => bucket.take()));
    // 5 immediately, 5 more refilled over ~500ms.
    expect(Date.now() - start).toBeGreaterThanOrEqual(400);
  });

  it('snaps image widths', () => {
    expect([undefined, 1, 80, 81, 300, 1000, 5000].map((w) => snapWidth(w))).toEqual([640, 80, 80, 160, 320, 1280, 1920]);
  });
});
