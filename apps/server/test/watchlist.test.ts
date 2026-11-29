import type { ServerEvent, WatchlistEntry } from '@opex/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addUser, call, seedBrowseLibrary, type SeededLibrary } from './browse-seed';
import { createTestEnv, type TestEnv } from './helpers';

let env: TestEnv;
let s: SeededLibrary;

beforeEach(async () => {
  env = await createTestEnv();
  s = seedBrowseLibrary(env.ctx);
});
afterEach(async () => {
  await env.close();
});

const list = async (qs = '', cookie?: string) => (await call<WatchlistEntry[]>(env, 'GET', `/api/watchlist${qs}`, undefined, cookie)).body;
const ids = (l: WatchlistEntry[]) => l.map((e) => e.item.id);
const add = async (id: number) => {
  await call(env, 'PUT', `/api/watchlist/${id}`);
  await new Promise((r) => setTimeout(r, 2));
};

describe('watchlist', () => {
  it('adds films and shows only, publishing watchlist-changed', async () => {
    const events: ServerEvent[] = [];
    const off = env.ctx.events.subscribe(env.adminId, (e) => events.push(e));
    const r = await call(env, 'PUT', `/api/watchlist/${s.movies.up}`);
    expect(r).toMatchObject({ status: 200, body: { itemId: s.movies.up, inWatchlist: true } });
    expect((await call(env, 'PUT', `/api/watchlist/${s.movies.up}`)).status).toBe(200); // idempotent
    expect((await call(env, 'PUT', `/api/watchlist/${s.episodes.bb101}`)).status).toBe(400);
    expect((await call(env, 'PUT', `/api/watchlist/${s.seasons.bb1}`)).status).toBe(400);
    expect((await call(env, 'PUT', '/api/watchlist/999999')).status).toBe(404);
    await call(env, 'DELETE', `/api/watchlist/${s.movies.up}`);
    off();
    expect(events).toContainEqual({ type: 'watchlist-changed', itemId: s.movies.up, inWatchlist: true });
    expect(events).toContainEqual({ type: 'watchlist-changed', itemId: s.movies.up, inWatchlist: false });
    expect(await list()).toEqual([]);
  });

  it('filters, sorts and flags finished items at the end', async () => {
    await add(s.movies.zodiac);
    await add(s.shows.bb);
    await add(s.movies.amelie);
    await add(s.shows.sev);
    await add(s.movies.up);

    expect(ids(await list())).toEqual([s.movies.up, s.shows.sev, s.movies.amelie, s.shows.bb, s.movies.zodiac]);
    expect(ids(await list('?sort=title'))).toEqual([s.movies.amelie, s.shows.bb, s.shows.sev, s.movies.up, s.movies.zodiac]);
    expect(ids(await list('?sort=release'))).toEqual([s.shows.sev, s.movies.up, s.shows.bb, s.movies.zodiac, s.movies.amelie]);
    expect(ids(await list('?filter=films'))).toEqual([s.movies.up, s.movies.amelie, s.movies.zodiac]);
    expect(ids(await list('?filter=tv'))).toEqual([s.shows.sev, s.shows.bb]);

    // Start one film, finish another, partly watch a show, finish a show.
    await call(env, 'POST', '/api/progress', { itemId: s.movies.zodiac, positionS: 900, durationS: 9420, state: 'paused' });
    await call(env, 'POST', `/api/items/${s.movies.up}/watched`, { watched: true });
    await call(env, 'POST', `/api/items/${s.episodes.bb101}/watched`, { watched: true });
    await call(env, 'POST', `/api/items/${s.shows.sev}/watched`, { watched: true });

    const all = await list();
    expect(ids(all)).toEqual([s.movies.amelie, s.shows.bb, s.movies.zodiac, s.movies.up, s.shows.sev]);
    expect(all.map((e) => e.finished)).toEqual([false, false, false, true, true]);
    expect(ids(await list('?filter=inprogress'))).toEqual([s.shows.bb, s.movies.zodiac]);
    expect(ids(await list('?filter=notstarted'))).toEqual([s.movies.amelie]);
    expect(all[0]!.item.inWatchlist).toBe(true);
    expect(all[0]!.addedAt).toBeTruthy();
  });

  it('is per user', async () => {
    await add(s.movies.up);
    const other = addUser(env, 'guest');
    expect(await list('', other.cookie)).toEqual([]);
  });
});
