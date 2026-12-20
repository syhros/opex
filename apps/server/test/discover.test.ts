import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DiscoverResult, WantedEntry, WatchlistEntry } from '@opex/shared';
import { eq } from 'drizzle-orm';
import { items, libraries, mediaFiles, users } from '../src/db/schema';
import { startFakeTmdb, type FakeTmdb } from './fake-tmdb';
import { createTestEnv, type TestEnv } from './helpers';

describe('discover (TMDB search) and wanted titles', () => {
  let env: TestEnv;
  let tmdb: FakeTmdb;
  let orbitId: number;

  beforeAll(async () => {
    tmdb = await startFakeTmdb();
    env = await createTestEnv({ tmdbApiBase: tmdb.apiBase, tmdbImageBase: tmdb.imageBase });
    env.ctx.settings.setTmdbKey('good-key');
    const lib = env.ctx.db.insert(libraries).values({ name: 'Films', type: 'movies', paths: [env.dir] }).returning().get();
    orbitId = env.ctx.db.insert(items).values({ libraryId: lib.id, kind: 'movie', title: 'Orbit', sortTitle: 'Orbit', year: 2022, tmdbId: 900003, matchState: 'matched' }).returning().get().id;
  });
  afterAll(async () => {
    await env.close();
    await tmdb.close();
  });

  const inject = (method: 'GET' | 'PUT' | 'DELETE', url: string, payload?: unknown) => env.app.inject({ method, url, headers: { cookie: env.cookie }, payload: payload as object });

  it('finds titles on TMDB and marks the ones already in a library', async () => {
    const res = await inject('GET', '/api/discover/search?q=orbit');
    expect(res.statusCode, res.body).toBe(200);
    const list = res.json<DiscoverResult[]>();
    const have = list.find((r) => r.tmdbId === 900003)!;
    const other = list.find((r) => r.tmdbId === 999001)!;
    expect(have).toMatchObject({ kind: 'movie', title: 'Orbit', year: 2022, inLibraryItemId: orbitId, wanted: false });
    expect(other).toMatchObject({ kind: 'movie', year: 1999, inLibraryItemId: null, wanted: false });
    expect(other.posterUrl).toContain('/w342/poster999001.jpg');
  });

  it('adds a title that is not in the library to the watchlist, then removes it', async () => {
    const add = await inject('PUT', '/api/wanted', { kind: 'movie', tmdbId: 999001, title: 'Orbit', year: 1999, posterPath: '/poster999001.jpg' });
    expect(add.statusCode, add.body).toBe(200);
    const wanted = (await inject('GET', '/api/wanted')).json<WantedEntry[]>();
    expect(wanted).toHaveLength(1);
    expect(wanted[0]).toMatchObject({ tmdbId: 999001, year: 1999, inLibraryItemId: null });
    expect((await inject('GET', '/api/discover/search?q=orbit')).json<DiscoverResult[]>().find((r) => r.tmdbId === 999001)?.wanted).toBe(true);
    // Once a library item has that TMDB id, the entry links to it.
    env.ctx.db.insert(items).values({ libraryId: 1, kind: 'movie', title: 'Orbit', sortTitle: 'Orbit', year: 1999, tmdbId: 999001, matchState: 'matched' }).run();
    expect((await inject('GET', '/api/wanted')).json<WantedEntry[]>()[0]!.inLibraryItemId).not.toBeNull();
    expect((await inject('DELETE', '/api/wanted/movie/999001')).statusCode).toBe(200);
    expect((await inject('GET', '/api/wanted')).json<WantedEntry[]>()).toHaveLength(0);
  });

  it('keeps a watchlisted title on the watchlist once it reaches the library (e.g. downloaded)', async () => {
    const add = await inject('PUT', '/api/wanted', { kind: 'movie', tmdbId: 999002, title: 'Arrival Day', year: 2010 });
    expect(add.statusCode, add.body).toBe(200);
    const addedAt = (await inject('GET', '/api/wanted')).json<WantedEntry[]>().find((w) => w.tmdbId === 999002)!.addedAt;
    // It downloads and the scan + match put it in the library.
    const itemId = env.ctx.db.insert(items).values({ libraryId: 1, kind: 'movie', title: 'Arrival Day', sortTitle: 'Arrival Day', year: 2010, tmdbId: 999002, matchState: 'matched' }).returning().get().id;
    env.ctx.db.insert(mediaFiles).values({ libraryId: 1, itemId, path: path.join(env.dir, 'Arrival Day (2010).mkv'), size: 1024, mtime: 1, probeState: 'done' }).run();
    const list = (await inject('GET', '/api/watchlist')).json<WatchlistEntry[]>();
    expect(list.find((e) => e.item.id === itemId)).toMatchObject({ addedAt, finished: false });
    expect((await inject('GET', `/api/items/${itemId}`)).json<{ inWatchlist: boolean }>().inWatchlist).toBe(true);

    // Taking it off the watchlist takes it off for good (it doesn't come back from the old entry).
    expect((await inject('DELETE', `/api/watchlist/${itemId}`)).statusCode).toBe(200);
    expect((await inject('GET', '/api/watchlist')).json<WatchlistEntry[]>().some((e) => e.item.id === itemId)).toBe(false);
    expect((await inject('GET', '/api/wanted')).json<WantedEntry[]>().some((w) => w.tmdbId === 999002)).toBe(false);
  });

  it('rejects a poster path that is not a TMDB file path', async () => {
    const res = await inject('PUT', '/api/wanted', { kind: 'movie', tmdbId: 5, title: 'X', posterPath: 'https://evil.example/x.jpg' });
    expect(res.statusCode).toBe(400);
  });

  it('finds a film’s official trailer, and says when there is none', async () => {
    const res = await inject('GET', '/api/discover/trailer/movie/900003');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ key: 'official1' });
    const none = await inject('GET', '/api/discover/trailer/movie/900002');
    expect(none.json()).toEqual({ key: null, name: null });
    // Cached: asking again doesn't go back to TMDB.
    const before = tmdb.requests.filter((r) => r.startsWith('/movie/900003/videos')).length;
    await inject('GET', '/api/discover/trailer/movie/900003');
    expect(tmdb.requests.filter((r) => r.startsWith('/movie/900003/videos')).length).toBe(before);
  });
  it('finds a show’s trailer from its TV videos', async () => {
    const res = await inject('GET', '/api/discover/trailer/show/900003');
    expect(res.statusCode, res.body).toBe(200);
    // Not the film with the same number, and not the opening credits.
    expect(res.json()).toMatchObject({ key: 'show900003' });
    expect(tmdb.requests.some((r) => r.startsWith('/tv/900003/videos'))).toBe(true);
    expect((await inject('GET', '/api/discover/trailer/person/1')).statusCode).toBe(400);
  });
  it('lists what’s trending, popular and top rated on TMDB, marking what you have, and asks TMDB once in a while', async () => {
    const get = async (list: string, kind: string) => {
      const res = await inject('GET', `/api/discover/lists/${list}?kind=${kind}`);
      expect(res.statusCode, res.body).toBe(200);
      return res.json<DiscoverResult[]>();
    };
    const trending = await get('trending', 'movie');
    expect(trending.map((r) => r.title)).toEqual(['Paper Moons', 'Big Buck Test', 'Chroma Peak', 'Orbit']);
    expect(trending.find((r) => r.tmdbId === 900003)).toMatchObject({ inLibraryItemId: orbitId });
    expect(trending[0]).toMatchObject({ kind: 'movie', tmdbId: 990001, year: 2026, inLibraryItemId: null, wanted: false, rating: 7.5 });
    expect((await get('popular', 'movie'))[0]!.title).toBe('Orbit');
    expect((await get('top_rated', 'show')).map((r) => [r.kind, r.title])).toEqual([['show', 'Night Ferry'], ['show', 'Signal Lost'], ['show', 'Harbour Lights']]);
    // Top rated is TMDB's own list, with no vote floor (D10).
    expect(tmdb.requests.some((r) => r.startsWith('/tv/top_rated?'))).toBe(true);
    expect(tmdb.requests.some((r) => r.startsWith('/discover/'))).toBe(false);
    const asked = tmdb.lists.length;
    await get('trending', 'movie');
    expect(tmdb.lists.length).toBe(asked);
    expect((await inject('GET', '/api/discover/lists/upcoming?kind=movie')).statusCode).toBe(400);
  });

  it('shows someone with an age limit only the listed titles already here for them', async () => {
    const kid = env.ctx.db.insert(users).values({ username: 'kid', passwordHash: 'x', maxAge: 12 }).returning().get();
    const { token } = env.ctx.auth.createSession(kid.id, 'vitest');
    env.ctx.db.update(items).set({ certification: 'PG' }).where(eq(items.id, orbitId)).run();
    const res = await env.app.inject({ method: 'GET', url: '/api/discover/lists/trending?kind=movie', headers: { cookie: `opex_session=${token}` } });
    expect(res.json<DiscoverResult[]>().map((r) => r.title)).toEqual(['Orbit']);
  });
});
