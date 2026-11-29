import type { ItemSummary, ServerEvent } from '@opex/shared';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { userItemState } from '../src/db/schema';
import { getContinueWatching, recordProgress } from '../src/services/watch';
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

const progress = (body: Record<string, unknown>, cookie?: string) => call<Record<string, unknown>>(env, 'POST', '/api/progress', body, cookie);
const stateOf = (itemId: number, userId = env.adminId) =>
  env.ctx.db
    .select()
    .from(userItemState)
    .where(and(eq(userItemState.userId, userId), eq(userItemState.itemId, itemId)))
    .get();
const continueIds = async (cookie?: string) => (await call<ItemSummary[]>(env, 'GET', '/api/continue', undefined, cookie)).body.map((i) => i.id);

describe('POST /progress', () => {
  it('stores the position and marks watched at 90%', async () => {
    const id = s.movies.inception; // 8880 s
    const r1 = await progress({ itemId: id, positionS: 1000, durationS: 8880, state: 'playing' });
    expect(r1.status).toBe(200);
    expect(r1.body).toMatchObject({ itemId: id, positionS: 1000, watched: false, becameWatched: false });
    expect(stateOf(id)).toMatchObject({ positionS: 1000, watched: false, playCount: 0 });
    expect(stateOf(id)!.lastPlayedAt).toBeTruthy();

    const r2 = await progress({ itemId: id, positionS: 7900, durationS: 8880, state: 'playing' });
    expect(r2.body).toMatchObject({ watched: false });
    const r3 = await progress({ itemId: id, positionS: 8000, durationS: 8880, state: 'playing' });
    expect(r3.body).toMatchObject({ watched: true, becameWatched: true });
    expect(stateOf(id)).toMatchObject({ watched: true, playCount: 1, positionS: 8000 });
    expect(stateOf(id)!.watchedAt).toBeTruthy();
    // Further reports don't count another play.
    await progress({ itemId: id, positionS: 8100, durationS: 8880, state: 'playing' });
    expect(stateOf(id)!.playCount).toBe(1);
    // Stopping near the end clears the resume point.
    await progress({ itemId: id, positionS: 8200, durationS: 8880, state: 'stopped' });
    expect(stateOf(id)).toMatchObject({ positionS: 0, watched: true });
    expect(await continueIds()).not.toContain(id);
  });

  it('marks watched when the credits are reached, and honours the configured percentage', async () => {
    const r = await progress({ itemId: s.movies.up, positionS: 4000, durationS: 5760, state: 'playing', creditsReached: true });
    expect(r.body).toMatchObject({ watched: true, becameWatched: true });
    env.ctx.settings.update({ markWatchedPercent: 60 });
    const r2 = await progress({ itemId: s.movies.zodiac, positionS: 6000, durationS: 9420, state: 'paused' });
    expect(r2.body).toMatchObject({ watched: true });
  });

  it('falls back to the file duration and rejects shows and unknown items', async () => {
    const r = await progress({ itemId: s.episodes.bb101, positionS: 300, durationS: 0, state: 'paused' });
    expect(r.body).toMatchObject({ durationS: 2700 });
    expect((await progress({ itemId: s.shows.bb, positionS: 1, durationS: 10, state: 'paused' })).status).toBe(400);
    expect((await progress({ itemId: 999999, positionS: 1, durationS: 10, state: 'paused' })).status).toBe(404);
    expect((await progress({ itemId: s.movies.up, positionS: -1, durationS: 10, state: 'paused' })).status).toBe(400);
  });

  it('publishes progress (with deviceId) and continue-changed to the user\'s other devices only', async () => {
    const mine: ServerEvent[] = [];
    const theirs: ServerEvent[] = [];
    const other = addUser(env, 'guest');
    const off1 = env.ctx.events.subscribe(env.adminId, (e) => mine.push(e));
    const off2 = env.ctx.events.subscribe(other.id, (e) => theirs.push(e));
    await progress({ itemId: s.movies.inception, positionS: 1200, durationS: 8880, state: 'paused', deviceId: 'phone-1' });
    off1();
    off2();
    expect(mine).toContainEqual({
      type: 'progress',
      itemId: s.movies.inception,
      positionS: 1200,
      durationS: 8880,
      watched: false,
      state: 'paused',
      deviceId: 'phone-1',
    });
    expect(mine).toContainEqual({ type: 'continue-changed' });
    expect(theirs).toEqual([]);
  });

  it('exports recordProgress for the playback manager', () => {
    const r = recordProgress(env.ctx, env.adminId, { itemId: s.movies.up, positionS: 100, durationS: 5760, state: 'playing' });
    expect(r.positionS).toBe(100);
    expect(getContinueWatching(env.ctx, env.adminId).map((i) => i.id)).toEqual([s.movies.up]);
  });
});

describe('Continue Watching / On Deck', () => {
  it('lists in-progress items newest first, plus the next episode of started shows', async () => {
    await progress({ itemId: s.movies.zodiac, positionS: 600, durationS: 9420, state: 'paused' });
    await call(env, 'POST', `/api/items/${s.episodes.bb101}/watched`, { watched: true });
    await progress({ itemId: s.movies.inception, positionS: 600, durationS: 8880, state: 'paused' });
    expect(await continueIds()).toEqual([s.movies.inception, s.episodes.bb102, s.movies.zodiac]);

    // An in-progress episode replaces the On Deck pick for that show.
    await progress({ itemId: s.episodes.bb103, positionS: 300, durationS: 2700, state: 'paused' });
    expect(await continueIds()).toEqual([s.episodes.bb103, s.movies.inception, s.movies.zodiac]);
    // Finishing it moves On Deck past it (and past the watched ones).
    await progress({ itemId: s.episodes.bb103, positionS: 2650, durationS: 2700, state: 'stopped' });
    const ids = await continueIds();
    expect(ids[0]).toBe(s.episodes.bb201);
    expect(ids).not.toContain(s.episodes.bb102);

    // Finished shows have no On Deck entry; specials are never picked.
    await call(env, 'POST', `/api/items/${s.seasons.bb2}/watched`, { watched: true });
    expect(await continueIds()).toEqual([s.movies.inception, s.movies.zodiac]);
  });

  it('ignores show activity older than 60 days', async () => {
    await call(env, 'POST', `/api/items/${s.episodes.bb101}/watched`, { watched: true });
    const old = new Date(Date.now() - 61 * 86400_000).toISOString();
    env.ctx.db.update(userItemState).set({ watchedAt: old, lastPlayedAt: old }).run();
    expect(await continueIds()).toEqual([]);
  });

  it('hides an item until its next progress report', async () => {
    await progress({ itemId: s.movies.zodiac, positionS: 600, durationS: 9420, state: 'paused' });
    await call(env, 'POST', `/api/items/${s.episodes.bb101}/watched`, { watched: true });
    expect((await call(env, 'DELETE', `/api/continue/${s.movies.zodiac}`)).status).toBe(200);
    expect((await call(env, 'DELETE', `/api/continue/${s.episodes.bb102}`)).status).toBe(200);
    expect(await continueIds()).toEqual([]);
    await progress({ itemId: s.movies.zodiac, positionS: 700, durationS: 9420, state: 'paused' });
    expect(await continueIds()).toEqual([s.movies.zodiac]);
    expect((await call(env, 'DELETE', '/api/continue/999999')).status).toBe(404);
  });

  it('leaves out a watched film part-way through a rewatch', async () => {
    await call(env, 'POST', `/api/items/${s.movies.zodiac}/watched`, { watched: true });
    await progress({ itemId: s.movies.zodiac, positionS: 900, durationS: 9420, state: 'paused' });
    await progress({ itemId: s.movies.inception, positionS: 600, durationS: 8880, state: 'paused' });
    expect(await continueIds()).toEqual([s.movies.inception]);
  });

  it('is per user', async () => {
    const other = addUser(env, 'guest');
    await progress({ itemId: s.movies.zodiac, positionS: 600, durationS: 9420, state: 'paused' });
    expect(await continueIds(other.cookie)).toEqual([]);
  });
});

describe('POST /items/:id/watched', () => {
  it('recurses into shows and seasons and publishes events', async () => {
    const events: ServerEvent[] = [];
    const off = env.ctx.events.subscribe(env.adminId, (e) => events.push(e));
    const r = await call<{ itemIds: number[]; watched: boolean }>(env, 'POST', `/api/items/${s.shows.bb}/watched`, { watched: true });
    off();
    const e = s.episodes;
    expect(r.body.itemIds.sort()).toEqual([s.shows.bb, e.bb101, e.bb102, e.bb103, e.bb201, e.bb202, e.bb001].sort());
    for (const id of [e.bb101, e.bb202, e.bb001]) expect(stateOf(id)).toMatchObject({ watched: true, playCount: 1, positionS: 0 });
    expect(events.map((x) => x.type)).toEqual(['watched', 'continue-changed']);

    await call(env, 'POST', `/api/items/${s.seasons.bb1}/watched`, { watched: false });
    expect(stateOf(e.bb101)).toMatchObject({ watched: false });
    expect(stateOf(e.bb201)).toMatchObject({ watched: true });
    const show = (await call<ItemSummary>(env, 'GET', `/api/items/${s.shows.bb}`)).body;
    expect(show.unwatchedCount).toBe(3);

    // Marking a watched item watched again doesn't bump the play count.
    await call(env, 'POST', `/api/items/${e.bb201}/watched`, { watched: true });
    expect(stateOf(e.bb201)!.playCount).toBe(1);
    expect((await call(env, 'POST', '/api/items/999999/watched', { watched: true })).status).toBe(404);
  });
});

describe('GET /items/:id/next', () => {
  it('returns the next episode, or null', async () => {
    const r = await call<ItemSummary | null>(env, 'GET', `/api/items/${s.episodes.bb103}/next`);
    expect(r.status).toBe(200);
    expect(r.body?.id).toBe(s.episodes.bb201);
    expect((await call(env, 'GET', `/api/items/${s.episodes.bb202}/next`)).body).toBeNull();
    expect((await call(env, 'GET', `/api/items/${s.movies.up}/next`)).body).toBeNull();
  });
});

describe('resumePositionFor', () => {
  it('resumes from the saved position unless finished or barely started', async () => {
    const { resumePositionFor } = await import('../src/services/watch');
    const st = (positionS: number, watched = false) => ({ positionS, durationS: 7000, watched });
    expect(resumePositionFor(undefined, 7000, 90)).toBe(0);
    expect(resumePositionFor(st(1234.5), 7000, 90)).toBe(1234.5);
    expect(resumePositionFor(st(3), 7000, 90)).toBe(0); // barely started
    expect(resumePositionFor(st(6500), 7000, 90)).toBe(0); // past the watched mark
    expect(resumePositionFor(st(1234.5, true), 7000, 90)).toBe(0); // finished
    expect(resumePositionFor(st(1234.5), 0, 90)).toBe(1234.5); // unknown file duration: the saved one decides
  });
});
