import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { items, libraries, userItemState } from '../src/db/schema';
import { normalizeAddress, parseCsv, parseHistoryFile, readJellyfin, readKodi } from '../src/services/importSources';
import { createTestEnv, type TestEnv } from './helpers';

let server: http.Server;
let base: string;
let env: TestEnv;
let filmId: number;
let episodeId: number;

const json = (res: http.ServerResponse, body: unknown, status = 200) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const url = new URL(req.url!, 'http://x');
      // ── Jellyfin ──
      if (url.pathname === '/Users/AuthenticateByName') {
        const b = JSON.parse(raw) as { Username: string; Pw: string };
        if (b.Pw !== 'pw') return json(res, {}, 401);
        return json(res, { AccessToken: 'tok', User: { Id: 'u1' } });
      }
      if (url.pathname === '/Users/u1/Items') {
        if (req.headers['x-emby-token'] !== 'tok') return json(res, {}, 401);
        const types = url.searchParams.get('IncludeItemTypes');
        const filter = url.searchParams.get('Filters');
        if (types === 'Series') return json(res, { Items: [{ Id: 's1', Type: 'Series', Name: 'Harbour Lights', ProductionYear: 2019, ProviderIds: { Tmdb: '700001' } }], TotalRecordCount: 1 });
        if (filter === 'IsPlayed')
          return json(res, {
            Items: [
              { Id: 'm1', Type: 'Movie', Name: 'Orbit', ProductionYear: 2020, ProviderIds: { Tmdb: '900003', Imdb: 'tt1' }, UserData: { Played: true, LastPlayedDate: '2025-01-02T10:00:00Z' } },
              { Id: 'e1', Type: 'Episode', Name: 'Two', SeriesId: 's1', ParentIndexNumber: 1, IndexNumber: 2, UserData: { Played: true } },
            ],
            TotalRecordCount: 2,
          });
        if (filter === 'IsResumable')
          return json(res, {
            Items: [
              { Id: 'm1', Type: 'Movie', Name: 'Orbit', UserData: { Played: true } },
              { Id: 'm2', Type: 'Movie', Name: 'Later', ProviderIds: { Tmdb: '900005' }, RunTimeTicks: 60_000_000_000, UserData: { PlaybackPositionTicks: 12_000_000_000 } },
            ],
            TotalRecordCount: 2,
          });
      }
      // ── Kodi ──
      if (url.pathname === '/jsonrpc') {
        if (req.headers.authorization !== `Basic ${Buffer.from('kodi:pw').toString('base64')}`) return json(res, {}, 401);
        const call = JSON.parse(raw) as { id: number; method: string };
        const result =
          call.method === 'VideoLibrary.GetMovies'
            ? {
                movies: [
                  { title: 'Orbit', year: 2020, playcount: 1, lastplayed: '2025-01-02 10:00:00', uniqueid: { tmdb: '900003' } },
                  { title: 'Unseen', year: 2021, playcount: 0, resume: { position: 0, total: 0 } },
                  { title: 'Later', playcount: 0, resume: { position: 300, total: 6000 }, imdbnumber: 'tt5' },
                ],
              }
            : call.method === 'VideoLibrary.GetTVShows'
              ? { tvshows: [{ tvshowid: 7, title: 'Harbour Lights', year: 2019, uniqueid: { tmdb: '700001', tvdb: '123' } }] }
              : { episodes: [{ tvshowid: 7, title: 'Two', season: 1, episode: 2, playcount: 2 }] };
        return json(res, { jsonrpc: '2.0', id: call.id, result });
      }
      json(res, {}, 404);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  env = await createTestEnv();
  const films = env.ctx.db.insert(libraries).values({ name: 'Films', type: 'movies', paths: [env.dir] }).returning().get().id;
  const tv = env.ctx.db.insert(libraries).values({ name: 'TV', type: 'shows', paths: [env.dir] }).returning().get().id;
  filmId = env.ctx.db.insert(items).values({ libraryId: films, kind: 'movie', title: 'Orbit', sortTitle: 'Orbit', year: 2020, tmdbId: 900003, matchState: 'matched' }).returning().get().id;
  const show = env.ctx.db.insert(items).values({ libraryId: tv, kind: 'show', title: 'Harbour Lights', sortTitle: 'Harbour Lights', tmdbId: 700001, matchState: 'matched' }).returning().get().id;
  episodeId = env.ctx.db
    .insert(items)
    .values({ libraryId: tv, kind: 'episode', showId: show, seasonNumber: 1, episodeNumber: 2, title: 'Two', sortTitle: 'Two', matchState: 'matched' })
    .returning()
    .get().id;
});

afterAll(async () => {
  await env?.close();
  server.close();
});

const stateOf = (itemId: number) => env.ctx.db.select().from(userItemState).where(and(eq(userItemState.userId, env.adminId), eq(userItemState.itemId, itemId))).get();

describe('import sources', () => {
  it('adds http:// to a bare address', () => {
    expect(normalizeAddress('192.168.1.5:8096/')).toBe('http://192.168.1.5:8096');
    expect(normalizeAddress('https://media.example')).toBe('https://media.example');
  });

  it('reads Jellyfin (and Emby): watched and started films and episodes, once each', async () => {
    const got = await readJellyfin(fetch, { url: base, username: 'me', password: 'pw', app: 'Jellyfin' });
    expect(got).toHaveLength(3);
    expect(got.find((e) => e.title === 'Orbit')).toMatchObject({ kind: 'movie', tmdbId: 900003, imdbId: 'tt1', watched: true });
    expect(got.find((e) => e.title === 'Later')).toMatchObject({ watched: false, positionS: 1200, durationS: 6000 });
    expect(got.find((e) => e.kind === 'episode')).toMatchObject({ showTitle: 'Harbour Lights', showTmdbId: 700001, season: 1, episode: 2 });
    await expect(readJellyfin(fetch, { url: base, username: 'me', password: 'no', app: 'Emby' })).rejects.toThrow(/Emby refused/);
  });

  it('reads Kodi over JSON-RPC, skipping what was never played', async () => {
    const got = await readKodi(fetch, { url: base, username: 'kodi', password: 'pw' });
    expect(got.map((e) => e.title)).toEqual(['Orbit', 'Later', 'Two']);
    expect(got[1]).toMatchObject({ imdbId: 'tt5', positionS: 300, durationS: 6000 });
    expect(got[2]).toMatchObject({ kind: 'episode', showTmdbId: 700001, showTvdbId: 123, watched: true });
    await expect(readKodi(fetch, { url: base })).rejects.toThrow(/refused/);
  });

  it('parses CSV with quotes and a JSON file, counting rows it skips', () => {
    expect(parseCsv('a,"b, c","say ""hi"""\r\n1,2,3\n')).toEqual([
      ['a', 'b, c', 'say "hi"'],
      ['1', '2', '3'],
    ]);
    const csv = parseHistoryFile('h.csv', 'kind,title,year,tmdbId,showTitle,season,episode,watched,positionS\nmovie,Orbit,2020,900003,,,,yes,\nepisode,Two,,,Harbour Lights,1,2,true,\nmovie,Nothing,,,,,,no,0\n');
    expect(csv.entries).toHaveLength(2);
    expect(csv.skipped).toBe(1);
    const js = parseHistoryFile('h.json', JSON.stringify({ entries: [{ kind: 'movie', title: 'Orbit', watched: true, positionS: 0 }, { bad: true }] }));
    expect(js).toMatchObject({ skipped: 1 });
    expect(() => parseHistoryFile('h.json', '{nope')).toThrow(/valid JSON/);
  });

  it('previews a file without writing, then applies it and keeps unmatched titles for later', async () => {
    const text = 'title,year,tmdbId,watched\nOrbit,2020,900003,yes\nArriving Soon,2024,900099,yes\n';
    const dry = env.ctx.imports.file(env.adminId, 'h.csv', text, true);
    expect(dry).toMatchObject({ entries: 2, matched: 1, applied: 1, unmatched: ['Arriving Soon (2024)'] });
    expect(stateOf(filmId)).toBeUndefined();

    env.ctx.imports.file(env.adminId, 'h.csv', text, false);
    expect(stateOf(filmId)).toMatchObject({ watched: true });
    expect(env.ctx.imports.status()).toMatchObject({ source: 'file', state: 'done', applied: 1, waiting: 1 });

    // The missing film arrives: the waiting entry lands.
    const later = env.ctx.db.insert(items).values({ libraryId: 1, kind: 'movie', title: 'Arriving Soon', sortTitle: 'Arriving Soon', year: 2024, tmdbId: 900099, matchState: 'matched' }).returning().get().id;
    expect(env.ctx.imports.applyPending(env.adminId)).toBe(1);
    expect(stateOf(later)).toMatchObject({ watched: true });
    expect(env.ctx.imports.status().waiting).toBe(0);
  });

  it('imports from Kodi through the route, in the background', async () => {
    const res = await env.app.inject({ method: 'POST', url: '/api/admin/import/kodi', headers: { cookie: env.cookie }, payload: { url: base, username: 'kodi', password: 'pw' } });
    expect(res.statusCode).toBe(200);
    await expect.poll(() => env.ctx.imports.status().state).toBe('done');
    expect(stateOf(episodeId)).toMatchObject({ watched: true });
    const bad = await env.app.inject({ method: 'POST', url: '/api/admin/import/trakt', headers: { cookie: env.cookie }, payload: {} });
    expect(bad.statusCode).toBe(400);
  });
});
