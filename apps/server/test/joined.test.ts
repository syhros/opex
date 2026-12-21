import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FriendSpeeds, ItemSummary, LibraryItemsResponse, TitleSourcesResponse } from '@opex/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { items, libraries, mediaFiles, remoteServers, users } from '../src/db/schema';
import { friendsWith, mergeJoined } from '../src/services/joined';
import { normTitle, sameTitle } from '../src/services/sameTitle';
import { addUser } from './browse-seed';
import { createTestEnv, type TestEnv } from './helpers';

const item = (id: number, title: string, extra: Partial<ItemSummary> = {}): ItemSummary =>
  ({ id, kind: 'movie', title, sortTitle: title, year: 2020, resolution: '1080p', tmdbId: null, remote: null, ...extra }) as ItemSummary;

describe('merging friends’ titles', () => {
  it('keeps this server’s copy, otherwise the friend copy with the best resolution', () => {
    const sam = { serverId: 1, serverName: 'Sam' };
    const alex = { serverId: 2, serverName: 'Alex' };
    const merged = mergeJoined(
      [item(1, 'Orbit', { tmdbId: 10 })],
      [
        item(5, 'Orbit', { tmdbId: 10, resolution: '4K', remote: sam }),
        item(6, 'Copper Coast', { tmdbId: 11, resolution: '1080p', remote: sam }),
        item(9, 'Copper Coast', { tmdbId: 11, resolution: '4K', remote: alex }),
      ],
    );
    expect(merged.map((m) => [m.title, m.remote?.serverName ?? 'home', m.resolution])).toEqual([
      ['Orbit', 'home', '1080p'],
      ['Copper Coast', 'Alex', '4K'],
    ]);
  });
});

describe('recognising the same title', () => {
  const t = (title: string, year: number | null, tmdbId: number | null = null, kind: 'movie' | 'show' = 'movie') => ({ kind, title, sortTitle: title, year, tmdbId });

  it('ignores case, accents, punctuation and a leading “The”', () => {
    expect(normTitle('The Amélie & Co: Part II!')).toBe(normTitle('amelie and co part ii'));
    expect(sameTitle(t('Ali G: Who Iz I?', 2026, 1727734), t('Ali G Who Iz I', 2026))).toBe(true);
  });

  it('matches a friend copy with no TMDB id, or a year apart, by name', () => {
    expect(sameTitle(t('Avatar', 2009, 19995), t('Avatar', null))).toBe(true);
    expect(sameTitle(t('Avatar', 2009, 19995), t('Avatar', 2010))).toBe(true);
    expect(sameTitle(t('Avatar', 2009, 19995), t('Avatar', 2004))).toBe(false);
  });

  it('trusts TMDB ids: different ids are different titles unless name and year are identical', () => {
    expect(sameTitle(t('Avatar', 2009, 19995), t('Avatar', 2009, 999))).toBe(true);
    expect(sameTitle(t('Dune', 2021, 438631), t('Dune', 1984, 841))).toBe(false);
    expect(sameTitle(t('Dune', 2021, 438631), t('Dune Part One', 2021, 438631))).toBe(true);
    expect(sameTitle(t('Dune', 2021, 1), t('Dune', 2021, 1, 'show'))).toBe(false);
  });
});

describe('one card per title, with every copy', () => {
  const sam = { serverId: 1, serverName: 'Sam' };
  const alex = { serverId: 2, serverName: 'Alex' };

  it('folds friends’ copies into yours even without a TMDB id', () => {
    const merged = mergeJoined(
      [item(212, 'Avatar', { tmdbId: 19995, year: 2009 }), item(218, 'Ali G: Who Iz I?', { tmdbId: 1727734, year: 2026 })],
      [item(40, 'Avatar', { tmdbId: null, year: 2009, resolution: '4K', remote: sam }), item(41, 'Ali G - Who Iz I', { tmdbId: null, year: 2026, remote: sam })],
    );
    expect(merged.map((m) => m.id)).toEqual([212, 218]);
    expect(merged[0]!.sources).toEqual([
      { serverId: null, serverName: null, itemId: 212, resolution: '1080p', hdr: undefined },
      { serverId: 1, serverName: 'Sam', itemId: 40, resolution: '4K', hdr: undefined },
    ]);
  });

  it('a friends-only title shows the best copy and lists the rest; single copies carry no sources', () => {
    const merged = mergeJoined(
      [item(1, 'Bramble')],
      [item(6, 'Copper Coast', { tmdbId: 11, remote: sam }), item(9, 'Copper Coast', { tmdbId: 11, resolution: '4K', remote: alex })],
    );
    expect(merged[0]!.sources ?? null).toBeNull();
    expect(merged[1]!.remote).toEqual(alex);
    expect(merged[1]!.sources?.map((s) => [s.serverName, s.itemId])).toEqual([
      ['Alex', 9],
      ['Sam', 6],
    ]);
  });
});

describe('joined library listing', () => {
  let env: TestEnv;
  let friend: http.Server;
  let auth: string | undefined;
  let filmsId: number;
  let libraryRequests = 0;

  beforeAll(async () => {
    const friendItems = [item(100, 'Anchor', { tmdbId: 20 }), item(101, 'Zephyr', { tmdbId: 21 }), item(102, 'Mine Too', { tmdbId: 30, resolution: '4K' })];
    friend = http.createServer((req, res) => {
      auth = req.headers.authorization;
      if (req.url!.startsWith('/api/search')) {
        const q = new URL(req.url!, 'http://x').searchParams;
        const films = q.get('type') === 'films' && q.get('q') === 'Mine Too' ? [item(102, 'Mine Too', { tmdbId: null, resolution: '4K' }), item(103, 'Mine Too 2', { tmdbId: null })] : [];
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ query: q.get('q'), films, shows: [], episodes: [], people: [], counts: { films: films.length, shows: 0, episodes: 0, people: 0 } }));
      }
      if (req.url === '/api/federation/info') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end('{"version":"1.0.0","libraries":[]}');
      }
      if (req.url!.startsWith('/api/federation/speedtest')) {
        res.writeHead(200, { 'content-type': 'application/octet-stream' });
        return res.end(Buffer.alloc(256 * 1024));
      }
      if (!req.url!.startsWith('/api/libraries/7/items')) {
        res.writeHead(404);
        return res.end();
      }
      libraryRequests++;
      const body: LibraryItemsResponse = { items: friendItems, total: friendItems.length, nextCursor: null, genres: ['Drama'], decades: [2020], letters: {} };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    });
    await new Promise<void>((r) => friend.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(friend.address() as AddressInfo).port}`;

    env = await createTestEnv();
    filmsId = env.ctx.db.insert(libraries).values({ name: 'Films', type: 'movies', paths: [env.dir] }).returning().get().id;
    for (const [title, tmdbId] of [['Mine Too', 30], ['Bramble', 31]] as const) {
      const itemId = env.ctx.db.insert(items).values({ libraryId: filmsId, kind: 'movie', title, sortTitle: title, year: 2020, tmdbId, matchState: 'matched' }).returning().get().id;
      env.ctx.db.insert(mediaFiles).values({ libraryId: filmsId, itemId, path: path.join(env.dir, `${title}.mkv`), size: 1, mtime: 1, probeState: 'done' }).run();
    }
    env.ctx.db
      .insert(remoteServers)
      .values({
        name: 'Sam',
        url,
        token: 'link-token',
        libraries: [
          { id: 7, name: 'Films', type: 'movies' },
          { id: 8, name: 'TV', type: 'shows' },
        ],
      })
      .run();
  });

  afterAll(async () => {
    await env?.close();
    friend?.close();
  });

  it('lists home and friends’ titles together, one of each, home first', async () => {
    const res = await env.app.inject({ method: 'GET', url: `/api/joined/libraries/${filmsId}/items?sort=title&limit=3`, headers: { cookie: env.cookie } });
    expect(res.statusCode).toBe(200);
    const page = res.json() as LibraryItemsResponse;
    expect(page.items.map((i) => [i.title, i.remote?.serverName ?? 'home'])).toEqual([
      ['Anchor', 'Sam'],
      ['Bramble', 'home'],
      ['Mine Too', 'home'],
    ]);
    expect(page.total).toBe(4);
    expect(page.genres).toContain('Drama');
    expect(auth).toBe('Bearer link-token');

    const next = await env.app.inject({ method: 'GET', url: `/api/joined/libraries/${filmsId}/items?sort=title&limit=3&cursor=${page.nextCursor}`, headers: { cookie: env.cookie } });
    const rest = next.json() as LibraryItemsResponse;
    expect(rest.items.map((i) => i.title)).toEqual(['Zephyr']);
    expect(rest.nextCursor).toBeNull();
  });

  it('a title on both servers carries both copies', async () => {
    const res = await env.app.inject({ method: 'GET', url: `/api/joined/libraries/${filmsId}/items?sort=title&limit=10`, headers: { cookie: env.cookie } });
    const mine = (res.json() as LibraryItemsResponse).items.find((i) => i.title === 'Mine Too')!;
    expect(mine.remote ?? null).toBeNull();
    expect(mine.sources?.map((s) => [s.serverName, s.itemId])).toEqual([
      [null, mine.id],
      ['Sam', 102],
    ]);
  });

  it('finds every copy of one title for the title’s page', async () => {
    const res = await env.app.inject({ method: 'GET', url: '/api/joined/sources?kind=movie&title=Mine%20Too&year=2020&tmdbId=30', headers: { cookie: env.cookie } });
    expect(res.statusCode).toBe(200);
    const { sources } = res.json() as TitleSourcesResponse;
    expect(sources.map((s) => [s.serverName, s.resolution])).toEqual([
      [null, null],
      ['Sam', '4K'],
    ]);
  });

  it('says which friends have titles you don’t (the mark on a Trending card), fetching their list once', async () => {
    const viewer = addUser(env, 'trending-joined');
    const user = { id: viewer.id, username: 'trending-joined', isAdmin: false };
    const before = libraryRequests;
    const want = (title: string, tmdbId: number) => ({ kind: 'movie' as const, title, sortTitle: title, year: 2020, tmdbId });
    // Rows asking at once share one fetch of Sam's Films.
    const [a, b] = await Promise.all([friendsWith(env.ctx, user, 'movie', [want('Anchor', 20), want('Unknown', 99)]), friendsWith(env.ctx, user, 'movie', [want('Zephyr', 21)])]);
    expect([...a]).toEqual([[20, ['Sam']]]);
    expect([...b]).toEqual([[21, ['Sam']]]);
    expect(libraryRequests - before).toBe(1);
    // Then it's kept for a minute.
    await friendsWith(env.ctx, user, 'movie', [want('Anchor', 20)]);
    expect(libraryRequests - before).toBe(1);
  });

  it('measures friends’ speed once and keeps it', async () => {
    const res = await env.app.inject({ method: 'GET', url: '/api/friends/servers/speeds?ids=1,99', headers: { cookie: env.cookie } });
    expect(res.statusCode).toBe(200);
    const speeds = res.json() as FriendSpeeds;
    expect(Object.keys(speeds)).toEqual(['1']);
    expect(speeds['1']!.mbps).toBeGreaterThan(0);
  });
  it('gives nothing of friends’ servers to someone with an age or library limit', async () => {
    // A friend's lists carry no age ratings, so this server can't apply the limit to them (D16).
    const kid = addUser(env, 'kid-joined');
    env.ctx.db.update(users).set({ maxAge: 12 }).where(eq(users.id, kid.id)).run();
    const get = (url: string, cookie: string) => env.app.inject({ method: 'GET', url, headers: { cookie } });
    const list = (await get(`/api/joined/libraries/${filmsId}/items?sort=title&limit=10`, kid.cookie)).json() as LibraryItemsResponse;
    expect(list.items.every((i) => !i.remote)).toBe(true);
    expect((await get('/api/friends/servers', kid.cookie)).json()).toEqual([]);
    const sources = (await get('/api/joined/sources?kind=movie&title=Mine%20Too&year=2020&tmdbId=30', kid.cookie)).json() as TitleSourcesResponse;
    expect(sources.sources.every((x) => x.serverName === null)).toBe(true);
    const sam = env.ctx.db.select().from(remoteServers).get()!;
    expect((await get(`/api/remote/${sam.id}/libraries/7/items`, kid.cookie)).statusCode).toBe(403);
    // Someone without limits still gets them.
    const adult = addUser(env, 'adult-joined');
    expect(((await get('/api/friends/servers', adult.cookie)).json() as unknown[]).length).toBe(1);
    expect((await get(`/api/remote/${sam.id}/libraries/7/items`, adult.cookie)).statusCode).toBe(200);
  });
});
