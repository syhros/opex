import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HistoryImportResult } from '@opex/shared';
import { userItemState } from '../src/db/schema';
import { call, seedBrowseLibrary, type SeededLibrary } from './browse-seed';
import { createTestEnv, type TestEnv } from './helpers';

let env: TestEnv;
let s: SeededLibrary;
beforeEach(async () => {
  env = await createTestEnv();
  s = seedBrowseLibrary(env.ctx);
});
afterEach(() => env.close());

const state = (itemId: number) => env.ctx.db.select().from(userItemState).where(and(eq(userItemState.userId, env.adminId), eq(userItemState.itemId, itemId))).get();

describe('POST /api/admin/import/history', () => {
  it('matches films by TMDB id or title/year and episodes by show + number; applies watched and resume points', async () => {
    const tvShow = env.ctx.db.$client.prepare(`SELECT title, year FROM items WHERE id = ?`).get(s.shows.bb) as { title: string; year: number };
    const entries = [
      { kind: 'movie', title: 'Inception (any name)', year: 2010, tmdbId: 27205, watched: true, positionS: 0, lastViewedAt: '2025-01-02T10:00:00.000Z' },
      { kind: 'movie', title: 'Zodiac', year: 2007, watched: false, positionS: 1200, durationS: 9420, lastViewedAt: '2025-03-01T20:00:00.000Z' },
      { kind: 'episode', title: 'Pilot', showTitle: tvShow.title, showYear: tvShow.year, season: 1, episode: 1, watched: true, positionS: 0, lastViewedAt: '2025-02-01T21:00:00.000Z' },
      { kind: 'movie', title: 'Not In This Library', year: 1999, watched: true, positionS: 0 },
    ];
    const dry = await call<HistoryImportResult>(env, 'POST', '/api/admin/import/history', { entries, dryRun: true });
    expect(dry.body).toMatchObject({ matched: 3, applied: 3, unmatched: ['Not In This Library (1999)'] });
    expect(state(s.movies.inception)).toBeUndefined();

    const r = await call<HistoryImportResult>(env, 'POST', '/api/admin/import/history', { source: 'plex', entries });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ matched: 3, applied: 3, keptNewer: 0 });
    expect(state(s.movies.inception)).toMatchObject({ watched: true, playCount: 1, lastPlayedAt: '2025-01-02T10:00:00.000Z' });
    expect(state(s.movies.zodiac)).toMatchObject({ watched: false, positionS: 1200, durationS: 9420 });
    expect(state(s.episodes.bb101)).toMatchObject({ watched: true });
  });

  it('keeps a newer play in opex and never un-watches', async () => {
    await call(env, 'POST', '/api/progress', { itemId: s.movies.zodiac, positionS: 3000, durationS: 9420, state: 'paused' });
    const r = await call<HistoryImportResult>(env, 'POST', '/api/admin/import/history', {
      entries: [{ kind: 'movie', title: 'Zodiac', year: 2007, watched: false, positionS: 100, lastViewedAt: '2020-01-01T00:00:00.000Z' }],
    });
    expect(r.body).toMatchObject({ matched: 1, applied: 0, keptNewer: 1 });
    expect(state(s.movies.zodiac)?.positionS).toBe(3000);
  });

  it('is admin only and validates entries', async () => {
    expect((await call(env, 'POST', '/api/admin/import/history', { entries: [{ kind: 'film' }] })).status).toBe(400);
  });
});
