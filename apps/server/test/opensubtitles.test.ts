import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { and, eq, isNotNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ItemSubtitlesResponse, MissingScanStatus, SettingsResponse, SubtitleSearchResponse } from '@opex/shared';
import { items, jobs, libraries, mediaFiles, mediaStreams } from '../src/db/schema';
import { syncSidecars } from '../src/library/scanner';
import { rankSubtitles, resetOpenSubtitles, searchQuery, type OsSubtitle } from '../src/metadata/opensubtitles';
import { resetSubtitleScans } from '../src/metadata/subtitleFinder';
import { createTestEnv, type TestEnv } from './helpers';

const sub = (o: Partial<OsSubtitle>): OsSubtitle => ({ id: '1', fileId: 1, language: 'en', downloads: 0, rating: 0, hearingImpaired: false, machineTranslated: false, hashMatch: false, release: '', ...o });

describe('ranking and query building', () => {
  it('prefers human translations, then most downloaded, then best rated', () => {
    const ranked = rankSubtitles([
      sub({ id: 'mt', downloads: 9000, machineTranslated: true }),
      sub({ id: 'low', downloads: 10, rating: 10 }),
      sub({ id: 'top', downloads: 500, rating: 6 }),
      sub({ id: 'tie', downloads: 500, rating: 8 }),
    ]);
    expect(ranked.map((s) => s.id)).toEqual(['tie', 'top', 'low', 'mt']);
  });
  it('sorts parameters and lower-cases them (the API redirects otherwise)', () => {
    expect(searchQuery({ type: 'Movie', languages: 'EN', tmdb_id: 603, order_by: 'download_count', year: undefined })).toBe('languages=en&order_by=download_count&tmdb_id=603&type=movie');
  });
});

interface FakeOs {
  base: string;
  remaining: number;
  downloads: number[];
  close(): Promise<void>;
}

async function startFakeOs(): Promise<FakeOs> {
  const state: FakeOs = { base: '', remaining: 2, downloads: [], close: async () => {} };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://x');
      const send = (code: number, json: unknown) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(json));
      };
      // The download link is a plain CDN URL (no API headers).
      if (url.pathname.startsWith('/file/')) {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        return res.end(`1
00:00:01,000 --> 00:00:02,000
file ${url.pathname.slice(6)}
`);
      }
      if (req.headers['api-key'] !== 'os-key') return send(401, { message: 'Invalid API key' });
      if (!/^opex v/.test(String(req.headers['user-agent']))) return send(400, { message: 'User-Agent required' });
      if (url.pathname === '/login' && req.method === 'POST') {
        const b = JSON.parse(body) as { username: string; password: string };
        if (b.username !== 'viewer' || b.password !== 'pw') return send(401, { message: 'bad login' });
        return send(200, { token: 'tok', base_url: 'localhost', user: { remaining_downloads: state.remaining } });
      }
      if (url.pathname === '/subtitles') {
        const keys = [...url.searchParams.keys()];
        if (keys.join() !== [...keys].sort().join()) return send(301, { message: 'unsorted' });
        const tmdb = url.searchParams.get('tmdb_id') ?? url.searchParams.get('parent_tmdb_id');
        if (url.searchParams.get('languages') !== 'en' || !tmdb) return send(200, { data: [] });
        const entry = (id: string, fileId: number, dl: number, mt = false) => ({ id, attributes: { language: 'en', download_count: dl, ratings: 5, machine_translated: mt, release: `rel-${id}`, files: [{ file_id: fileId }] } });
        if (tmdb === '900001') return send(200, { data: [entry('a', 11, 10), entry('b', 12, 9000, true), entry('c', 13, 300)] });
        if (tmdb === '910001') return send(200, { data: [entry(`e${url.searchParams.get('episode_number')}`, 20 + Number(url.searchParams.get('episode_number')), 100)] });
        return send(200, { data: [] });
      }
      if (url.pathname === '/download' && req.method === 'POST') {
        if (req.headers.authorization !== 'Bearer tok') return send(401, { message: 'login first' });
        if (state.remaining <= 0) return send(406, { message: 'quota', reset_time_utc: new Date(Date.now() + 3600_000).toISOString() });
        state.remaining--;
        const { file_id } = JSON.parse(body) as { file_id: number };
        state.downloads.push(file_id);
        return send(200, { link: `${state.base}/file/${file_id}`, remaining: state.remaining, reset_time_utc: new Date(Date.now() + 3600_000).toISOString() });
      }
      send(404, { message: 'not found' });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  state.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  state.close = () => new Promise((r) => server.close(() => r()));
  return state;
}

describe('OpenSubtitles downloads', () => {
  let env: TestEnv;
  let os: FakeOs;
  let movieFile: number;
  let movieId: number;
  const epFiles: number[] = [];

  beforeAll(async () => {
    resetOpenSubtitles();
    os = await startFakeOs();
    env = await createTestEnv({ openSubtitlesApiBase: os.base });
    const { ctx } = env;
    ctx.library.registerJobs();
    ctx.jobs.start();
    const lib = ctx.db.insert(libraries).values({ name: 'Films', type: 'movies', paths: [env.dir] }).returning().get();
    const tv = ctx.db.insert(libraries).values({ name: 'TV', type: 'shows', paths: [env.dir] }).returning().get();
    const movie = ctx.db.insert(items).values({ libraryId: lib.id, kind: 'movie', title: 'Big Buck Test', sortTitle: 'Big Buck Test', tmdbId: 900001, matchState: 'matched' }).returning().get();
    movieId = movie.id;
    const file = (libraryId: number, itemId: number, name: string) =>
      ctx.db.insert(mediaFiles).values({ libraryId, itemId, path: path.join(env.dir, name), size: 1, mtime: 1, probeState: 'done', duration: 60 }).returning().get().id;
    movieFile = file(lib.id, movie.id, 'bbt.mkv');
    // A file that already has an English sidecar must be skipped by "download missing".
    const other = ctx.db.insert(items).values({ libraryId: lib.id, kind: 'movie', title: 'Has Subs', sortTitle: 'Has Subs', tmdbId: 900002, matchState: 'matched' }).returning().get();
    const otherFile = file(lib.id, other.id, 'has.mkv');
    ctx.db.insert(mediaStreams).values({ fileId: otherFile, idx: -1, type: 'subtitle', codec: 'subrip', language: 'eng', externalPath: path.join(env.dir, 'has.en.srt') }).run();
    const show = ctx.db.insert(items).values({ libraryId: tv.id, kind: 'show', title: 'Signal Lost', sortTitle: 'Signal Lost', tmdbId: 910001, matchState: 'matched' }).returning().get();
    const season = ctx.db.insert(items).values({ libraryId: tv.id, kind: 'season', parentId: show.id, showId: show.id, seasonNumber: 1, title: 'Season 1', sortTitle: 'Season 1' }).returning().get();
    for (const n of [1, 2]) {
      const ep = ctx.db.insert(items).values({ libraryId: tv.id, kind: 'episode', parentId: season.id, showId: show.id, seasonNumber: 1, episodeNumber: n, title: `Ep ${n}`, sortTitle: `Ep ${n}` }).returning().get();
      epFiles.push(file(tv.id, ep.id, `s01e0${n}.mkv`));
    }
  });
  afterAll(async () => {
    await env.ctx.jobs.stop();
    await env.close();
    await os.close();
    resetOpenSubtitles();
  });

  const inject = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => env.app.inject({ method, url, headers: { cookie: env.cookie }, payload: payload as object });

  it('stores the key and account but never returns the password', async () => {
    const res = await inject('PUT', '/api/settings', { openSubtitlesApiKey: 'os-key', openSubtitlesUsername: 'viewer', openSubtitlesPassword: 'pw', subtitleLanguages: 'en' });
    expect(res.statusCode, res.body).toBe(200);
    const s = res.json<SettingsResponse>();
    expect(s).toMatchObject({ openSubtitlesApiKeySet: true, openSubtitlesUsername: 'viewer', openSubtitlesPasswordSet: true, subtitleFormat: 'srt' });
    expect(res.body).not.toContain('"pw"');
    const test = await inject('POST', '/api/admin/opensubtitles/test');
    expect(test.json()).toEqual({ ok: true, remaining: 2 });
  });

  it('downloads the most downloaded human subtitle for a film and registers it', async () => {
    const res = await inject('POST', `/api/items/${movieId}/subtitles`, {});
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<{ results: { state: string }[] }>().results).toEqual([{ fileId: movieFile, state: 'found' }]);
    expect(os.downloads).toEqual([13]);
    const st = env.ctx.db.select().from(mediaStreams).where(and(eq(mediaStreams.fileId, movieFile), isNotNull(mediaStreams.externalPath))).get()!;
    expect(st).toMatchObject({ language: 'eng', codec: 'subrip', title: 'OpenSubtitles', idx: -1 });
    expect(fs.readFileSync(st.externalPath!, 'utf8')).toContain('file 13');
    // A rescan's sidecar sync keeps downloaded subtitles.
    syncSidecars(env.ctx, movieFile, []);
    expect(env.ctx.db.select().from(mediaStreams).where(eq(mediaStreams.id, st.id)).get()).toBeDefined();
  });

  it('bulk-downloads missing subtitles and waits for the quota reset when it runs out', async () => {
    const res = await inject('POST', '/api/admin/subtitles/download-missing', {});
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<{ count: number }>().count).toBe(2); // two episodes; the film and "Has Subs" are covered
    const deadline = Date.now() + 15_000;
    let rows = env.ctx.db.select().from(jobs).where(eq(jobs.type, 'subtitles')).all();
    while (Date.now() < deadline && !(rows.some((j) => j.status === 'done') && rows.some((j) => j.status === 'queued' && j.error))) {
      await new Promise((r) => setTimeout(r, 100));
      rows = env.ctx.db.select().from(jobs).where(eq(jobs.type, 'subtitles')).all();
    }
    // One download left on the quota: episode 1 gets it, episode 2 waits for the reset.
    expect(os.downloads).toEqual([13, 21]);
    const waiting = rows.find((j) => j.status === 'queued')!;
    expect(waiting.error).toMatch(/download limit/);
    expect(new Date(waiting.runAfter).getTime()).toBeGreaterThan(Date.now() + 30 * 60_000);
    expect(env.ctx.db.select().from(mediaStreams).where(and(eq(mediaStreams.fileId, epFiles[0]!), eq(mediaStreams.type, 'subtitle'))).all()).toHaveLength(1);
  });
});

describe('finding subtitles: overview, free searches, picks', () => {
  let env: TestEnv;
  let os: FakeOs;
  let movieId: number;
  let movieFile: number;
  let showId: number;
  const epFiles: number[] = [];

  beforeAll(async () => {
    resetOpenSubtitles();
    resetSubtitleScans();
    os = await startFakeOs();
    os.remaining = 10;
    env = await createTestEnv({ openSubtitlesApiBase: os.base });
    const { ctx } = env;
    ctx.library.registerJobs();
    ctx.jobs.start();
    const lib = ctx.db.insert(libraries).values({ name: 'Films', type: 'movies', paths: [env.dir] }).returning().get();
    const tv = ctx.db.insert(libraries).values({ name: 'TV', type: 'shows', paths: [env.dir] }).returning().get();
    const file = (libraryId: number, itemId: number, name: string) =>
      ctx.db.insert(mediaFiles).values({ libraryId, itemId, path: path.join(env.dir, name), size: 1, mtime: 1, probeState: 'done', duration: 60 }).returning().get().id;
    movieId = ctx.db.insert(items).values({ libraryId: lib.id, kind: 'movie', title: 'Big Buck Test', sortTitle: 'Big Buck Test', tmdbId: 900001, matchState: 'matched' }).returning().get().id;
    movieFile = file(lib.id, movieId, 'bbt.mkv');
    showId = ctx.db.insert(items).values({ libraryId: tv.id, kind: 'show', title: 'Signal Lost', sortTitle: 'Signal Lost', tmdbId: 910001, matchState: 'matched' }).returning().get().id;
    const season = ctx.db.insert(items).values({ libraryId: tv.id, kind: 'season', parentId: showId, showId, seasonNumber: 1, title: 'Season 1', sortTitle: 'Season 1' }).returning().get();
    for (const n of [1, 2]) {
      const ep = ctx.db.insert(items).values({ libraryId: tv.id, kind: 'episode', parentId: season.id, showId, seasonNumber: 1, episodeNumber: n, title: `Ep ${n}`, sortTitle: `Ep ${n}` }).returning().get();
      epFiles.push(file(tv.id, ep.id, `s01e0${n}.mkv`));
    }
    // Episode 1 already has English subtitles inside the file (PGS).
    ctx.db.insert(mediaStreams).values({ fileId: epFiles[0]!, idx: 3, type: 'subtitle', codec: 'hdmv_pgs_subtitle', language: 'eng' }).run();
  });
  afterAll(async () => {
    resetSubtitleScans();
    await env.ctx.jobs.stop();
    await env.close();
    await os.close();
    resetOpenSubtitles();
  });

  const inject = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) => env.app.inject({ method, url, headers: { cookie: env.cookie }, payload: payload as object });
  const waitFor = async (cond: () => boolean | Promise<boolean>, ms = 15_000) => {
    const end = Date.now() + ms;
    while (!(await cond())) {
      if (Date.now() > end) throw new Error('timed out');
      await new Promise((r) => setTimeout(r, 100));
    }
  };

  it('lists what each episode has and what the whole series has, by language and format', async () => {
    expect((await inject('PUT', '/api/settings', { openSubtitlesApiKey: 'os-key', openSubtitlesUsername: 'viewer', openSubtitlesPassword: 'pw', subtitleLanguages: 'en' })).statusCode).toBe(200);
    const res = await inject('GET', `/api/items/${showId}/subtitles`);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json<ItemSubtitlesResponse>();
    expect(body).toMatchObject({ languages: ['en'], openSubtitles: true, coverage: [{ format: 'PGS', files: 1 }] });
    expect(body.files.map((f) => [f.label, f.missing, f.tracks.map((t) => `${t.format}/${t.source}`)])).toEqual([
      ['S1 E1 · Ep 1', [], ['PGS/embedded']],
      ['S1 E2 · Ep 2', ['en'], []],
    ]);
  });

  it('searches OpenSubtitles for a film without downloading anything (best first)', async () => {
    const res = await inject('GET', `/api/items/${movieId}/subtitles/search`);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json<SubtitleSearchResponse>();
    expect(body.language).toBe('en');
    expect(body.results.map((r) => r.subtitleId)).toEqual(['c', 'a', 'b']);
    expect(body.results[2]).toMatchObject({ machineTranslated: true, osFileId: 12 });
    expect(os.downloads).toEqual([]);
  });

  it('finds the best match for every file missing a subtitle, grouped by film and show', async () => {
    const start = await inject('POST', '/api/admin/subtitles/scan', {});
    expect(start.statusCode, start.body).toBe(200);
    expect(start.json<MissingScanStatus>()).toMatchObject({ scope: 'all', state: 'running', total: 2 });
    let st!: MissingScanStatus;
    await waitFor(async () => (st = (await inject('GET', '/api/admin/subtitles/scan')).json<MissingScanStatus>()).state !== 'running');
    expect(st).toMatchObject({ state: 'done', checked: 2, found: 2 });
    expect(st.groups.map((g) => [g.kind, g.title, g.entries.map((e) => [e.label, e.state, e.match?.subtitleId])])).toEqual([
      ['movie', 'Big Buck Test', [['Big Buck Test', 'found', 'c']]],
      ['show', 'Signal Lost', [['S1 E2 · Ep 2', 'found', 'e2']]],
    ]);
    expect(os.downloads).toEqual([]);
    // A run for one show is kept apart from the library-wide one.
    expect((await inject('POST', '/api/admin/subtitles/scan', { itemId: showId })).json<MissingScanStatus>()).toMatchObject({ scope: showId, total: 1 });
    expect((await inject('GET', '/api/admin/subtitles/scan')).json<MissingScanStatus>().scope).toBe('all');
  });

  it('downloads the picked results, not the top match', async () => {
    const res = await inject('POST', '/api/admin/subtitles/download', { picks: [{ fileId: movieFile, language: 'en', subtitleId: 'a', osFileId: 11, release: 'rel-a' }] });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ queued: 1 });
    await waitFor(() => os.downloads.includes(11));
    await waitFor(() => env.ctx.db.select().from(mediaStreams).where(and(eq(mediaStreams.fileId, movieFile), isNotNull(mediaStreams.externalPath))).all().length === 1);
    // The film's results now show which one it has (listed first), so it isn't offered again.
    const again = (await inject('GET', `/api/items/${movieId}/subtitles/search`)).json<SubtitleSearchResponse>();
    expect(again.results.map((r) => [r.subtitleId, r.downloaded])).toEqual([
      ['a', true],
      ['c', false],
      ['b', false],
    ]);
    // So does the "find missing" run it came from.
    const run = (await inject('GET', '/api/admin/subtitles/scan')).json<MissingScanStatus>();
    expect(run.groups.find((g) => g.title === 'Big Buck Test')!.entries[0]).toMatchObject({ downloaded: true });
    expect(run.groups.find((g) => g.title === 'Signal Lost')!.entries[0]).toMatchObject({ downloaded: false });
    // One result picked from an episode's list downloads straight away.
    const epItem = env.ctx.db.select().from(mediaFiles).where(eq(mediaFiles.id, epFiles[1]!)).get()!.itemId;
    const ep = await inject('POST', `/api/items/${epItem}/subtitles`, { pick: { subtitleId: 'e2', osFileId: 22 } });
    expect(ep.json<{ results: { state: string }[] }>().results).toEqual([{ fileId: epFiles[1], state: 'found' }]);
    expect(os.downloads).toEqual([11, 22]);
    const after = (await inject('GET', `/api/items/${showId}/subtitles`)).json<ItemSubtitlesResponse>();
    expect(after.files[1]!.tracks).toEqual([expect.objectContaining({ format: 'SRT', source: 'downloaded', language: 'eng' })]);
  });

  it('refuses a picked subtitle id that could leave the subtitles folder', async () => {
    const bad = await inject('POST', '/api/admin/subtitles/download', { picks: [{ fileId: movieFile, language: 'en', subtitleId: '../../../escape', osFileId: 11 }] });
    expect(bad.statusCode).toBe(400);
    const epItem = env.ctx.db.select().from(mediaFiles).where(eq(mediaFiles.id, epFiles[1]!)).get()!.itemId;
    const bad2 = await inject('POST', `/api/items/${epItem}/subtitles`, { pick: { subtitleId: 'a/b', osFileId: 22 } });
    expect(bad2.statusCode).toBe(400);
  });
});
