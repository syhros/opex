import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { items, libraries, userItemState, wanted, watchlist } from '../src/db/schema';
import { PlexService, tmdbIdOf } from '../src/services/plex';
import { createTestEnv, type TestEnv } from './helpers';

let env: TestEnv;
let server: http.Server;
let base: string;
let plex: PlexService;
let filmId: number;
let episodeId: number;

const twoOnTheList = [
  { type: 'movie', title: 'Unseen', year: 2021, Guid: [{ id: 'tmdb://900004' }] },
  { type: 'show', title: 'Not Here', year: 2020, Guid: [{ id: 'tmdb://700099' }] },
];
let watchlistEntries: unknown[] = twoOnTheList;

const meta = (path: string): unknown => {
  if (path === '/library/sections') return { MediaContainer: { Directory: [{ key: '1', type: 'movie' }, { key: '2', type: 'show' }] } };
  if (path.startsWith('/library/sections/1/all'))
    return {
      MediaContainer: {
        totalSize: 3,
        Metadata: [
          { ratingKey: '10', title: 'Orbit', Guid: [{ id: 'imdb://tt1' }, { id: 'tmdb://900003' }], viewCount: 2, lastViewedAt: 1790000000, duration: 6000000 },
          { ratingKey: '11', title: 'Unseen', Guid: [{ id: 'tmdb://900004' }] },
          { ratingKey: '12', title: 'Later', Guid: [{ id: 'tmdb://900005' }], viewOffset: 1200000, duration: 6000000 },
        ],
      },
    };
  if (path.startsWith('/library/sections/2/all?type=2')) return { MediaContainer: { Metadata: [{ ratingKey: '20', title: 'Harbour Lights', Guid: [{ id: 'tmdb://700001' }] }] } };
  if (path.startsWith('/library/sections/2/all?type=4'))
    return { MediaContainer: { Metadata: [{ grandparentRatingKey: '20', parentIndex: 1, index: 2, viewCount: 1, title: 'Two' }, { grandparentRatingKey: '20', parentIndex: 1, index: 3, title: 'Three' }] } };
  return null;
};

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.headers['x-plex-token'] !== 'tok' && !req.url!.startsWith('/api/v2/pins')) {
      res.writeHead(401);
      return res.end();
    }
    if (req.method === 'POST' && req.url!.startsWith('/api/v2/pins')) {
      res.writeHead(201, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ id: 5, code: 'ABCD' }));
    }
    if (req.url === '/api/v2/pins/5') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ id: 5, authToken: 'tok' }));
    }
    const path = req.url!.replace(/[?&]X-Plex-Container-(Start|Size)=\d+/g, '');
    // Like plex.tv's watchlist: pages of at most 100, and a 400 for a bigger page.
    if (path.startsWith('/discover/library/sections/watchlist/all')) {
      const q = new URL(req.url!, base).searchParams;
      const start = Number(q.get('X-Plex-Container-Start') ?? 0);
      const size = Number(q.get('X-Plex-Container-Size') ?? 20);
      if (size > 100) {
        res.writeHead(400, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ Error: { error: 'Bad Request', statusCode: 400 } }));
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ MediaContainer: { totalSize: watchlistEntries.length, size: Math.min(size, watchlistEntries.length - start), Metadata: watchlistEntries.slice(start, start + size) } }));
    }
    const body = meta(path);
    res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body ?? {}));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  env = await createTestEnv();
  plex = new PlexService(env.ctx, fetch, base, `${base}/discover`);
  const films = env.ctx.db.insert(libraries).values({ name: 'Films', type: 'movies', paths: [env.dir] }).returning().get().id;
  const tv = env.ctx.db.insert(libraries).values({ name: 'TV', type: 'shows', paths: [env.dir] }).returning().get().id;
  filmId = env.ctx.db.insert(items).values({ libraryId: films, kind: 'movie', title: 'Orbit', sortTitle: 'Orbit', tmdbId: 900003, matchState: 'matched' }).returning().get().id;
  env.ctx.db.insert(items).values({ libraryId: films, kind: 'movie', title: 'Unseen', sortTitle: 'Unseen', tmdbId: 900004, matchState: 'matched' }).run();
  const show = env.ctx.db.insert(items).values({ libraryId: tv, kind: 'show', title: 'Harbour Lights', sortTitle: 'Harbour Lights', tmdbId: 700001, matchState: 'matched' }).returning().get().id;
  const season = env.ctx.db.insert(items).values({ libraryId: tv, kind: 'season', parentId: show, showId: show, seasonNumber: 1, title: 'Season 1', sortTitle: 'Season 1', matchState: 'matched' }).returning().get().id;
  episodeId = env.ctx.db
    .insert(items)
    .values({ libraryId: tv, kind: 'episode', parentId: season, showId: show, seasonNumber: 1, episodeNumber: 2, title: 'Two', sortTitle: 'Two', matchState: 'matched' })
    .returning()
    .get().id;
});

afterAll(async () => {
  await env?.close();
  server.close();
});

const stateOf = (itemId: number) => env.ctx.db.select().from(userItemState).where(and(eq(userItemState.userId, env.adminId), eq(userItemState.itemId, itemId))).get();

describe('Plex import', () => {
  it('reads the TMDB id from Plex guids', () => {
    expect(tmdbIdOf({ Guid: [{ id: 'imdb://tt1' }, { id: 'tmdb://42' }] })).toBe(42);
    expect(tmdbIdOf({})).toBeNull();
  });

  it('signs in with a PIN', async () => {
    const pin = await plex.createPin();
    expect(pin.authUrl).toContain('code=ABCD');
    expect(await plex.checkPin(5)).toEqual({ done: true });
    expect(plex.token()).toBe('tok');
  });

  it('brings over watched films and episodes and the watchlist, keeping the rest for later', async () => {
    const { history, watchlist: list } = await plex.read(base);
    expect(history.map((h) => [h.kind, h.tmdbId, h.watched])).toEqual([
      ['movie', 900003, true],
      ['movie', 900005, false],
      ['episode', 700001, true],
    ]);
    expect(list).toHaveLength(2);

    plex.start(env.adminId, base);
    await expect.poll(() => plex.status().state).toBe('done');
    expect(stateOf(filmId)).toMatchObject({ watched: true, playCount: 2 });
    expect(stateOf(episodeId)).toMatchObject({ watched: true });
    // "Later" isn't in opex yet: it waits. The watchlist goes to the watchlist or "wanted".
    expect(plex.status()).toMatchObject({ found: { watched: 2, inProgress: 1, watchlist: 2 }, waiting: 1 });
    expect(env.ctx.db.select().from(watchlist).all()).toHaveLength(1);
    expect(env.ctx.db.select().from(wanted).all().map((w) => w.tmdbId)).toEqual([700099]);
  });

  it('reads a watchlist longer than one plex.tv page', async () => {
    watchlistEntries = Array.from({ length: 130 }, (_, i) => ({ type: 'movie', title: `Film ${i}`, year: 2000, Guid: [{ id: `tmdb://${800000 + i}` }] }));
    try {
      const { watchlist: list } = await plex.read(base);
      expect(list).toHaveLength(130);
      expect(new Set(list.map((w) => w.tmdbId)).size).toBe(130);
    } finally {
      watchlistEntries = twoOnTheList;
    }
  });

  it('applies waiting history once the title is matched, without overwriting opex progress', async () => {
    const later = env.ctx.db.insert(items).values({ libraryId: 1, kind: 'movie', title: 'Later', sortTitle: 'Later', tmdbId: 900005, matchState: 'matched' }).returning().get().id;
    expect(plex.applyPending(env.adminId).history).toBe(1);
    expect(stateOf(later)).toMatchObject({ watched: false, positionS: 1200 });
    expect(plex.status().waiting).toBe(0);

    // Something already started in opex stays as it is.
    env.ctx.db.update(userItemState).set({ watched: false, positionS: 30 }).where(eq(userItemState.itemId, filmId)).run();
    env.ctx.settings.setValue(`plex_pending_${env.adminId}`, { history: [{ kind: 'movie', tmdbId: 900003, title: 'Orbit', watched: true, positionS: 0, durationS: 0, playCount: 1, lastViewedAt: null }], watchlist: [] });
    plex.applyPending(env.adminId);
    expect(stateOf(filmId)).toMatchObject({ watched: false, positionS: 30 });
  });
});
