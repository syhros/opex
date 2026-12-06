/**
 * After an update, intro detection reads only episodes that aren't settled yet (an intro and
 * credits found, or markers from chapters or set by hand), not every episode again.
 */
import path from 'node:path';
import type { IntroShowsResponse } from '@opex/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { items, libraries, mediaFiles, type IntroMarker } from '../src/db/schema';
import { isSettled, seasonsNeedingIntro } from '../src/library/intro';
import { savePrints } from '../src/library/prints';
import { createTestEnv, type TestEnv } from './helpers';

const found: IntroMarker = { start: 60, end: 120, source: 'audio' };
const credits = { start: 2500, scenes: [], source: 'video' as const };
const checked = '2026-12-01T00:00:00.000Z';

describe('isSettled', () => {
  it('settles an episode with an intro and credits, or markers from chapters or by hand', () => {
    expect(isSettled({ checked: true, intro: found, creditsSource: 'video' })).toBe(true);
    expect(isSettled({ checked: true, intro: { start: 0, end: 80, source: 'chapter' }, creditsSource: null })).toBe(true);
    expect(isSettled({ checked: true, intro: { start: 0, end: 0, source: 'manual' }, creditsSource: null })).toBe(true);
  });
  it('reads again one that was never checked, or found only part', () => {
    expect(isSettled({ checked: false, intro: found, creditsSource: 'video' })).toBe(false);
    expect(isSettled({ checked: true, intro: found, creditsSource: null })).toBe(false);
    expect(isSettled({ checked: true, intro: null, creditsSource: 'video' })).toBe(false);
  });
});

describe('catching up after an update', () => {
  let env: TestEnv;
  const seasons: Record<string, number> = {};

  beforeAll(async () => {
    env = await createTestEnv();
    const db = env.ctx.db;
    const lib = db.insert(libraries).values({ name: 'TV', type: 'shows', paths: [env.dir] }).returning().get();
    const show = db.insert(items).values({ libraryId: lib.id, kind: 'show', title: 'Harbour', sortTitle: 'Harbour' }).returning().get();
    // One season per case, one episode each.
    const cases: [string, Partial<typeof mediaFiles.$inferInsert>, boolean][] = [
      ['new', {}, false],
      ['settled', { introCheckedAt: checked, intro: found, credits }, false],
      ['chapters', { introCheckedAt: checked, intro: { start: 0, end: 90, source: 'chapter' } }, false],
      ['nothing found, read before prints were kept', { introCheckedAt: checked }, false],
      ['nothing found, prints kept', { introCheckedAt: checked }, true],
    ];
    cases.forEach(([name, file, prints], n) => {
      const season = db.insert(items).values({ libraryId: lib.id, kind: 'season', title: name, sortTitle: name, parentId: show.id, showId: show.id, seasonNumber: n + 1 }).returning().get();
      seasons[name] = season.id;
      const ep = db
        .insert(items)
        .values({ libraryId: lib.id, kind: 'episode', title: name, sortTitle: name, parentId: season.id, showId: show.id, seasonNumber: n + 1, episodeNumber: 1 })
        .returning()
        .get();
      const f = db
        .insert(mediaFiles)
        .values({ libraryId: lib.id, itemId: ep.id, path: path.join(env.dir, `s${n + 1}.mkv`), size: 1, mtime: 1, probeState: 'done', duration: 2700, ...file })
        .returning()
        .get();
      if (prints) savePrints(env.ctx, f.id, 'head', { startS: 0, audio: new Uint32Array(10), video: new BigUint64Array(2) });
    });
  });
  afterAll(() => env.close());

  it('queues only the seasons with episodes still to read', () => {
    expect(seasonsNeedingIntro(env.ctx).sort()).toEqual([seasons['new']!, seasons['nothing found, read before prints were kept']!].sort());
  });

  it('says on the Intros page how many episodes are left to read', async () => {
    const res = await env.app.inject({ method: 'GET', url: '/api/admin/intros', headers: { cookie: env.cookie } });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<IntroShowsResponse>().toRead).toBe(2);
  });
});
