import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ItemSummary, LibraryItemsResponse } from '@opex/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import path from 'node:path';
import { items, libraries, mediaFiles, remoteServers } from '../src/db/schema';
import { mergeJoined } from '../src/services/joined';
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

describe('joined library listing', () => {
  let env: TestEnv;
  let friend: http.Server;
  let auth: string | undefined;
  let filmsId: number;

  beforeAll(async () => {
    const friendItems = [item(100, 'Anchor', { tmdbId: 20 }), item(101, 'Zephyr', { tmdbId: 21 }), item(102, 'Mine Too', { tmdbId: 30, resolution: '4K' })];
    friend = http.createServer((req, res) => {
      auth = req.headers.authorization;
      if (!req.url!.startsWith('/api/libraries/7/items')) {
        res.writeHead(404);
        return res.end();
      }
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
});
