/**
 * Friends' titles (joined libraries): marking watched goes to their server, the watchlist stays
 * here; and the joined Home mixes their rows into yours.
 */
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { HomeResponse, ItemSummary, LibraryItemsResponse, WatchlistEntry } from '@opex/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { federationLinks, items, libraries, remoteServers, type RemoteServer } from '../src/db/schema';
import { forgetJoinedHome, mergeHomes } from '../src/services/joined';
import { createTestEnv, type TestEnv } from './helpers';

const card = (id: number, title: string, extra: Partial<ItemSummary> = {}): ItemSummary =>
  ({
    id,
    kind: 'movie',
    libraryId: 7,
    title,
    sortTitle: title,
    year: 2020,
    tmdbId: null,
    genres: [],
    poster: null,
    backdrop: null,
    isNew: false,
    inWatchlist: false,
    state: null,
    addedAt: '2026-01-01T00:00:00.000Z',
    remote: null,
    ...extra,
  }) as ItemSummary;

const row = (kind: HomeResponse['rows'][number]['kind'], list: ItemSummary[]) => ({ id: kind, kind, title: kind, layout: 'poster' as const, items: list });

describe('mergeHomes', () => {
  const sam = { id: 3, name: 'Sam' } as RemoteServer;
  it('mixes friends’ Continue Watching and Recently added into yours by date, once per title, and takes turns in the hero', () => {
    const local: HomeResponse = {
      hero: [card(1, 'Mine A'), card(2, 'Mine B')],
      rows: [
        row('continue', [card(1, 'Mine A', { state: { lastPlayedAt: '2026-03-01T00:00:00Z' } as ItemSummary['state'] })]),
        row('recent-movies', [card(2, 'Mine B', { tmdbId: 50, addedAt: '2026-02-01T00:00:00Z' })]),
        row('watchlist', [card(9, 'Mine C')]),
      ],
    };
    const friend: HomeResponse = {
      hero: [card(100, 'Theirs A'), card(102, 'Mine B too', { tmdbId: 50 })],
      rows: [
        row('continue', [card(100, 'Theirs A', { state: { lastPlayedAt: '2026-04-01T00:00:00Z' } as ItemSummary['state'] })]),
        row('recent-movies', [card(102, 'Mine B too', { tmdbId: 50, addedAt: '2026-05-01T00:00:00Z' }), card(101, 'Theirs B', { addedAt: '2026-01-01T00:00:00Z' })]),
        row('watchlist', [card(103, 'Their list')]),
      ],
    };
    const out = mergeHomes(local, [{ remote: sam, home: friend }]);
    const titles = (kind: string) => out.rows.find((r) => r.kind === kind)!.items.map((i) => `${i.title}${i.remote ? ` (${i.remote.serverName})` : ''}`);
    expect(titles('continue')).toEqual(['Theirs A (Sam)', 'Mine A']);
    // Their copy of a film you have yourself is left out.
    expect(titles('recent-movies')).toEqual(['Mine B', 'Theirs B (Sam)']);
    // Your own rows stay yours.
    expect(titles('watchlist')).toEqual(['Mine C']);
    expect(out.hero.map((i) => i.title)).toEqual(['Mine A', 'Theirs A', 'Mine B']);
  });

  it('leaves out friends’ copies of anything in your library, matched loosely', () => {
    const local: HomeResponse = { hero: [], rows: [row('recent-movies', [])] };
    const friend: HomeResponse = {
      hero: [card(200, 'avatar', { year: 2009 })],
      rows: [row('recent-movies', [card(200, 'avatar', { year: 2009 }), card(201, 'Orbit', { year: 2020 })])],
    };
    const out = mergeHomes(local, [{ remote: sam, home: friend }], [{ kind: 'movie', title: 'Avatar', sortTitle: 'Avatar', year: 2009, tmdbId: 19995 }]);
    expect(out.rows[0]!.items.map((i) => i.title)).toEqual(['Orbit']);
    expect(out.hero).toEqual([]);
  });

  it('is just your Home with no friends', () => {
    const local: HomeResponse = { hero: [], rows: [row('continue', [card(1, 'Mine')])] };
    expect(mergeHomes(local, [])).toBe(local);
  });
});

describe('friends’ titles', () => {
  let env: TestEnv;
  let friend: http.Server;
  let serverId: number;
  const hits: string[] = [];
  const theirs = { anchorTitle: 'Anchor' };

  beforeAll(async () => {
    friend = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        hits.push(`${req.method} ${req.url}${body ? ` ${body}` : ''}`);
        const send = (data: unknown) => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(data));
        };
        // The friend says inWatchlist about their own server: opex here answers for you.
        const anchor = card(100, theirs.anchorTitle, { inWatchlist: false });
        const zephyr = card(101, 'Zephyr', { inWatchlist: true });
        if (req.url === '/api/items/100') return send({ ...anchor, cast: [], seasons: [] });
        if (req.url === '/api/items/102') return send(card(102, 'An episode', { kind: 'episode' }));
        if (req.url!.startsWith('/api/libraries/7/items')) {
          const page: LibraryItemsResponse = { items: [anchor, zephyr], total: 2, nextCursor: null, genres: [], decades: [], letters: {} };
          return send(page);
        }
        if (req.url === '/api/home') return send({ hero: [], rows: [row('recent-movies', [anchor, zephyr])] } satisfies HomeResponse);
        if (req.method === 'POST' && req.url === '/api/items/100/watched') return send({ ok: true });
        res.writeHead(404);
        res.end();
      });
    });
    await new Promise<void>((r) => friend.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(friend.address() as AddressInfo).port}`;
    env = await createTestEnv();
    const films = env.ctx.db.insert(libraries).values({ name: 'Films', type: 'movies', paths: [env.dir] }).returning().get().id;
    env.ctx.db.insert(items).values({ libraryId: films, kind: 'movie', title: 'Bramble', sortTitle: 'Bramble', year: 2020, matchState: 'matched' }).run();
    serverId = env.ctx.db
      .insert(remoteServers)
      .values({ name: 'Sam', url, token: 'link-token', libraries: [{ id: 7, name: 'Films', type: 'movies' }] })
      .returning()
      .get().id;
  });
  afterAll(async () => {
    await env?.close();
    friend?.close();
  });
  beforeEach(() => {
    hits.length = 0;
    forgetJoinedHome(env.adminId);
  });

  const api = (method: 'GET' | 'PUT' | 'DELETE' | 'POST', url: string, payload?: object) => env.app.inject({ method, url, payload, headers: { cookie: env.cookie } });

  it('keeps a friend’s title on your watchlist here, with a friend badge', async () => {
    const put = await api('PUT', `/api/watchlist/remote/${serverId}/100`);
    expect(put.statusCode, put.body).toBe(200);
    const list = (await api('GET', '/api/watchlist')).json<WatchlistEntry[]>();
    expect(list.map((e) => [e.item.title, e.item.remote?.serverName, e.item.inWatchlist])).toEqual([['Anchor', 'Sam', true]]);
    // Only films and shows.
    expect((await api('PUT', `/api/watchlist/remote/${serverId}/102`)).statusCode).toBe(400);
    expect((await api('PUT', `/api/watchlist/remote/999/100`)).statusCode).toBe(404);
  });

  it('answers “on your watchlist” for friends’ titles everywhere they show, and refreshes the saved card', async () => {
    theirs.anchorTitle = 'Anchor (Director’s Cut)';
    const page = (await api('GET', `/api/remote/${serverId}/items/100`)).json<ItemSummary>();
    expect(page.inWatchlist).toBe(true);
    const joined = (await api('GET', `/api/joined/libraries/${env.ctx.db.select().from(libraries).get()!.id}/items?sort=title`)).json<LibraryItemsResponse>();
    expect(joined.items.filter((i) => i.remote).map((i) => [i.title, i.inWatchlist])).toEqual([
      ['Anchor (Director’s Cut)', true],
      ['Zephyr', false],
    ]);
    const list = (await api('GET', '/api/watchlist')).json<WatchlistEntry[]>();
    expect(list[0]!.item.title).toBe('Anchor (Director’s Cut)');
  });

  it('marks a friend’s title watched on their server, through the proxy', async () => {
    const res = await api('POST', `/api/remote/${serverId}/items/100/watched`, { watched: true });
    expect(res.statusCode, res.body).toBe(200);
    expect(hits).toContain('POST /api/items/100/watched {"watched":true}');
  });

  it('mixes the friend’s Home into yours with ?joined=1, marked for your watchlist', async () => {
    const home = (await api('GET', '/api/home?joined=1')).json<HomeResponse>();
    const recent = home.rows.find((r) => r.kind === 'recent-movies')!;
    expect(recent.items.filter((i) => i.remote).map((i) => [i.title, i.inWatchlist])).toEqual([
      ['Anchor (Director’s Cut)', true],
      ['Zephyr', false],
    ]);
    // Without it, just yours.
    hits.length = 0;
    forgetJoinedHome(env.adminId);
    await api('GET', '/api/home');
    expect(hits).toEqual([]);
  });

  it('never mixes friends into the Home a friend’s server asks for', async () => {
    const token = 'their-link-token';
    env.ctx.db
      .insert(federationLinks)
      .values({ name: 'Alex', libraryIds: [], tokenHash: crypto.createHash('sha256').update(token).digest('hex') })
      .run();
    const res = await env.app.inject({ method: 'GET', url: '/api/home?joined=1', headers: { authorization: `Bearer ${token}`, 'x-opex-remote-user-id': '7', 'x-opex-remote-user-name': 'alex' } });
    expect(res.statusCode, res.body).toBe(200);
    expect(hits.filter((h) => h.startsWith('GET /api/home'))).toEqual([]);
  });

  it('takes a friend’s title off your watchlist', async () => {
    expect((await api('DELETE', `/api/watchlist/remote/${serverId}/100`)).statusCode).toBe(200);
    expect((await api('GET', '/api/watchlist')).json<WatchlistEntry[]>()).toEqual([]);
    expect((await api('GET', `/api/remote/${serverId}/items/100`)).json<ItemSummary>().inWatchlist).toBe(false);
  });
});
