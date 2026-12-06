import path from 'node:path';
import type { IntroApplyResult, IntroEpisode, IntroShowResponse, IntroShowsResponse } from '@opex/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { items, libraries, mediaFiles, mediaStreams } from '../src/db/schema';
import { savePrints, POINT_S, VIDEO_STEP_S, type Prints } from '../src/library/prints';
import { createTestEnv, type TestEnv } from './helpers';

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s;
  };
}
const audio = (s: number, seed: number) => Array.from({ length: Math.round(s / POINT_S) }, rng(seed));
const video = (s: number, seed: number) => {
  const r = rng(seed);
  return Array.from({ length: Math.round(s / VIDEO_STEP_S) }, () => (BigInt(r() | 1) << 32n) | BigInt(r()));
};

/** A 600 s head: own material, a 6 s title card at `cardAt` (picture only), own material. */
function head(seed: number, cardAt: number, card: bigint[]): Prints {
  const v = [...video(cardAt, seed), ...card];
  v.push(...video(600 - v.length * VIDEO_STEP_S, seed + 1));
  return { startS: 0, audio: new Uint32Array(audio(600, seed + 2)), video: BigUint64Array.from(v) };
}
const tail = (seed: number, startS: number): Prints => ({ startS, audio: new Uint32Array(audio(300, seed + 3)), video: BigUint64Array.from(video(300, seed + 4)) });

describe('intros review', () => {
  let env: TestEnv;
  let showId: number;
  const files: number[] = [];
  const card = video(6, 999);
  const cardAt = [250, 184, 201, 230];

  beforeAll(async () => {
    env = await createTestEnv();
    const db = env.ctx.db;
    const lib = db.insert(libraries).values({ name: 'TV', type: 'shows', paths: [env.dir] }).returning().get();
    const show = db.insert(items).values({ libraryId: lib.id, kind: 'show', title: 'The Doctor', sortTitle: 'Doctor' }).returning().get();
    showId = show.id;
    const season = db.insert(items).values({ libraryId: lib.id, kind: 'season', title: 'Season 1', sortTitle: 'Season 1', parentId: show.id, showId: show.id, seasonNumber: 1 }).returning().get();
    for (let i = 0; i < 4; i++) {
      const ep = db
        .insert(items)
        .values({ libraryId: lib.id, kind: 'episode', title: `Episode ${i + 1}`, sortTitle: `Episode ${i + 1}`, parentId: season.id, showId: show.id, seasonNumber: 1, episodeNumber: i + 1 })
        .returning()
        .get();
      const f = db
        .insert(mediaFiles)
        .values({ libraryId: lib.id, itemId: ep.id, path: path.join(env.dir, `e${i + 1}.mkv`), size: 1, mtime: 1, probeState: 'done', duration: 2700 })
        .returning()
        .get();
      db.insert(mediaStreams).values([
        { fileId: f.id, idx: 0, type: 'video', codec: 'hevc' },
        { fileId: f.id, idx: 1, type: 'audio', codec: 'aac' },
      ]).run();
      files.push(f.id);
      // Episode 4's card was re-encoded slightly differently.
      savePrints(env.ctx, f.id, 'head', head(10 * (i + 1), cardAt[i]!, i === 3 ? card.map((h, k) => (k % 2 ? h ^ 0b11n : h)) : card));
      savePrints(env.ctx, f.id, 'tail', tail(10 * (i + 1), 2400));
    }
  });
  afterAll(() => env.close());

  const api = (method: 'GET' | 'PUT' | 'POST', url: string, payload?: unknown) => env.app.inject({ method, url, payload: payload as object, headers: { cookie: env.cookie } });

  it('finds a picture-only title card from the stored prints', async () => {
    const r = await api('POST', `/api/admin/intros/${showId}/recheck`);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ queued: 0 });
    const show = (await api('GET', `/api/admin/intros/${showId}`)).json<IntroShowResponse>();
    const eps = show.seasons[0]!.episodes;
    expect(eps).toHaveLength(4);
    eps.forEach((e, i) => {
      expect(e.intro, `episode ${i + 1}`).not.toBeNull();
      expect(e.intro!.start).toBeCloseTo(cardAt[i]!, 0);
      expect(e.intro!.source).toBe('video');
      expect(e.printed).toBe(true);
    });
    const list = (await api('GET', '/api/admin/intros')).json<IntroShowsResponse>();
    expect(list.shows[0]).toMatchObject({ showId, episodes: 4, intro: 4, notFound: 0, unchecked: 0, manual: 0 });
  });

  it('keeps a hand-set intro, and a hand-set "none", through re-detection', async () => {
    const set = await api('PUT', `/api/admin/intros/files/${files[0]}`, { intro: { start: 248, end: 258 } });
    expect(set.statusCode).toBe(200);
    expect(set.json<IntroEpisode>().intro).toEqual({ start: 248, end: 258, source: 'manual' });
    await api('PUT', `/api/admin/intros/files/${files[1]}`, { intro: null });
    await api('POST', `/api/admin/intros/${showId}/recheck`);
    const eps = (await api('GET', `/api/admin/intros/${showId}`)).json<IntroShowResponse>().seasons[0]!.episodes;
    expect(eps[0]!.intro).toEqual({ start: 248, end: 258, source: 'manual' });
    expect(eps[1]!.intro).toEqual({ start: 0, end: 0, source: 'manual' });
    const list = (await api('GET', '/api/admin/intros')).json<IntroShowsResponse>();
    expect(list.shows[0]).toMatchObject({ intro: 3, notFound: 1, manual: 2 });
  });

  it('finds a marked intro in the other episodes, leaving hand-set ones alone', async () => {
    await api('PUT', `/api/admin/intros/files/${files[0]}`, { intro: { start: 250, end: 256 } });
    const r = await api('POST', `/api/admin/intros/files/${files[0]}/apply`, { part: 'intro', scope: 'season' });
    expect(r.statusCode).toBe(200);
    expect(r.json<IntroApplyResult>()).toEqual({ found: 2, missed: 0, skipped: 1 });
    const eps = (await api('GET', `/api/admin/intros/${showId}`)).json<IntroShowResponse>().seasons[0]!.episodes;
    expect(eps[2]!.intro!.source).toBe('template');
    expect(eps[2]!.intro!.start).toBeCloseTo(201, 0);
    expect(eps[3]!.intro!.start).toBeCloseTo(230, 0);
    expect(eps[1]!.intro!.source).toBe('manual');
  });

  it('hands an episode back to detection', async () => {
    const r = await api('PUT', `/api/admin/intros/files/${files[1]}`, { reset: ['intro'] });
    expect(r.json<IntroEpisode>().intro).toMatchObject({ source: 'video' });
    expect(r.json<IntroEpisode>().intro!.start).toBeCloseTo(184, 0);
  });

  it('refuses a marker it can’t look for, and checks ranges', async () => {
    expect((await api('PUT', `/api/admin/intros/files/${files[2]}`, { intro: { start: 2690, end: 2710 } })).statusCode).toBe(400);
    await api('PUT', `/api/admin/intros/files/${files[2]}`, { intro: { start: 900, end: 930 } });
    expect((await api('POST', `/api/admin/intros/files/${files[2]}/apply`, { part: 'intro', scope: 'show' })).statusCode).toBe(400);
    env.ctx.db.update(mediaFiles).set({ credits: null }).where(eq(mediaFiles.id, files[2]!)).run();
    expect((await api('POST', `/api/admin/intros/files/${files[2]}/apply`, { part: 'credits', scope: 'show' })).json()).toMatchObject({ error: 'no_marker' });
  });

  it('compares only sound when picture is off, and keeps one of the two on', async () => {
    const settings = (body: object) => env.app.inject({ method: 'PUT', url: '/api/settings', payload: body, headers: { cookie: env.cookie } });
    expect((await settings({ introPicture: false })).statusCode).toBe(200);
    // Switching it off changes no markers.
    let eps = (await api('GET', `/api/admin/intros/${showId}`)).json<IntroShowResponse>().seasons[0]!.episodes;
    expect(eps[1]!.intro).toMatchObject({ source: 'video' });
    // Looking again: the title card is picture only, so sound alone finds nothing; hand-set ones stay.
    await api('POST', `/api/admin/intros/${showId}/recheck`);
    eps = (await api('GET', `/api/admin/intros/${showId}`)).json<IntroShowResponse>().seasons[0]!.episodes;
    expect(eps[1]!.intro).toBeNull();
    expect(eps[0]!.intro).toEqual({ start: 250, end: 256, source: 'manual' });
    const both = await settings({ introSound: false });
    expect(both.statusCode).toBe(400);
    expect(env.ctx.settings.get()).toMatchObject({ introSound: true, introPicture: false });
    expect((await settings({ introPicture: true })).statusCode).toBe(200);
    await api('POST', `/api/admin/intros/${showId}/recheck`);
    eps = (await api('GET', `/api/admin/intros/${showId}`)).json<IntroShowResponse>().seasons[0]!.episodes;
    expect(eps[1]!.intro).toMatchObject({ source: 'video' });
  });
});
