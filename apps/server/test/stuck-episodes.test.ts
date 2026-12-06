/**
 * Episodes left unmatched under a matched show (from a friend's library on 1.0.12): every
 * name is a plain SxxEyy, but each sat at "SxxEyy wasn't found on TMDB" for good, because
 * nothing ever asked TMDB again. Retry and a full scan now do; and anime episodes a stale
 * ID list put in the wrong place go back to their file's numbers and are placed again.
 */
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Ctx } from '../src/context';
import { items } from '../src/db/schema';
import { resetAnimeIds, setAnilistPacing } from '../src/metadata/anime';
import { startFakeTmdb, type FakeTmdb, type FakeTmdbOptions, type Show } from './fake-tmdb';
import { createTestEnv, type TestEnv } from './helpers';

const range = (season: number, from: number, to: number): [number, number][] => Array.from({ length: to - from + 1 }, (_, i) => [season, from + i]);

const SHOWS: Show[] = [
  { id: 136311, name: 'Shrinking', year: 2023, seasons: { 1: 10, 2: 12 }, cast: [] },
  { id: 95396, name: 'Severance', year: 2022, seasons: { 1: 9, 2: 10 }, cast: [] },
  { id: 248830, name: 'Stick', year: 2025, seasons: { 1: 10, 2: 10 }, cast: [] },
  { id: 157239, name: 'Alien: Earth', year: 2025, seasons: { 1: 8 }, cast: [] },
  // TMDB keeps it in one long season; its "Seasons" episode group splits it like the releases.
  { id: 95479, name: 'JUJUTSU KAISEN', year: 2020, seasons: { 1: 59 }, cast: [], anime: true },
];
const GROUPS: FakeTmdbOptions['episodeGroups'] = { 95479: [{ name: 'Seasons', seasons: [range(1, 1, 24), range(1, 25, 47), range(1, 48, 59)] }] };

// The ID list as it stood: it numbers the later seasons one season too far on.
const STALE_IDS = [
  { type: 'TV', anilist_id: 113415, themoviedb_id: { tv: 95479 }, season: { tmdb: 1 } },
  { type: 'TV', anilist_id: 145064, themoviedb_id: { tv: 95479 }, season: { tmdb: 2 } },
  { type: 'TV', anilist_id: 172463, themoviedb_id: { tv: 95479 }, season: { tmdb: 1 }, episode_offset: { tmdb: 47 } },
  { type: 'TV', anilist_id: 209895, themoviedb_id: { tv: 95479 }, season: { tmdb: 1 }, episode_offset: { tmdb: 59 } },
];

const FILES = [
  'Shrinking.S01.2160p.ATVP.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX/Shrinking.S01E01.Coin.Flip.2160p.ATVP.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX.mkv',
  'Shrinking.S01.2160p.ATVP.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX/Shrinking.S01E07.Apology.Tour.2160p.ATVP.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX.mkv',
  'Shrinking.S01.2160p.ATVP.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX/Shrinking.S01E08.Boop.2160p.ATVP.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX.mkv',
  'Shrinking.S01.2160p.ATVP.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX/Shrinking.S01E10.Closure.2160p.ATVP.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX.mkv',
  'Shrinking.S02.2160p.ATVP.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX/Shrinking.S02E10.Changing.Patterns.2160p.ATVP.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX.mkv',
  'Severance.S01.2160p.ATVP.WEB-DL.DDP5.1.Atmos.DV.HDR10+.H.265-CRFW/Severance.S01E07.Defiant.Jazz.2160p.ATVP.WEB-DL.DDP5.1.Atmos.DV.HDR10+.H.265-CRFW.mkv',
  'Stick.S02E02.Don’t.Be.Summer.Mayonnaise.2160p.ATVP.WEB-DL.DDP5.1.Atmos.DoVi.HDR.H.265-playWEB/Stick.S02E02.Don’t.Be.Summer.Mayonnaise.2160p.ATVP.WEB-DL.DDP5.1.Atmos.DoVi.HDR.H.265-playWEB.mkv',
  'Alien.Earth.S01E01.DV.HDR.2160p.WEB.H265-SuccessfulCrab/alien.earth.s01e01.dv.hdr.2160p.web.h265-successfulcrab.mkv',
  'Jujutsu.Kaisen.S02.REPACK2.1080p.BluRay.DUAL.FLAC.2.0.x264-Kitsune/Jujutsu.Kaisen.S02E12.Dull.Knife.REPACK2.1080p.BluRay.DUAL.FLAC.2.0.x264-Kitsune.mkv',
  'JUJUTSU KAISEN (2020) S03E01 (1080p CR WEB-DL H264 AAC 2.0) [AnoZu].mkv',
  'Jujutsu.Kaisen.S03E03.About.the.Culling.Game.1080p.CR.WEB-DL.DDP2.0.H.264-Dooky.mkv',
];

async function waitIdle(ctx: Ctx, timeoutMs = 60_000): Promise<void> {
  const start = Date.now();
  let quiet = 0;
  while (Date.now() - start < timeoutMs) {
    const c = ctx.jobs.counts();
    if (c.queued === 0 && c.running === 0) {
      if (++quiet >= 4) return;
    } else quiet = 0;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`jobs didn't settle: ${JSON.stringify(ctx.jobs.counts())}`);
}

describe('episodes stuck unmatched under a matched show', () => {
  let tmdb: FakeTmdb;
  let ids: http.Server;
  let env: TestEnv;
  let libraryId: number;

  beforeAll(async () => {
    tmdb = await startFakeTmdb(undefined, { shows: SHOWS, episodeGroups: GROUPS });
    // The first time round TMDB couldn't give these seasons, as can happen (a blip, a new season).
    for (const s of ['136311/1', '136311/2', '95396/1', '248830/2', '157239/1']) tmdb.missingSeasons.add(s);
    ids = http.createServer((req, res) => {
      res.writeHead(req.url === '/ids.json' ? 200 : 404, { 'Content-Type': 'application/json' });
      res.end(req.url === '/ids.json' ? JSON.stringify(STALE_IDS) : '{}');
    });
    await new Promise<void>((r) => ids.listen(0, '127.0.0.1', r));
    const idsBase = `http://127.0.0.1:${(ids.address() as AddressInfo).port}`;
    setAnilistPacing(0);
    resetAnimeIds();
    env = await createTestEnv({ tmdbApiBase: tmdb.apiBase, tmdbImageBase: tmdb.imageBase, anilistApiBase: `${idsBase}/graphql`, animeIdsUrl: `${idsBase}/ids.json` });
    const root = path.join(env.dir, 'Torrents');
    for (const f of FILES) {
      fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      fs.writeFileSync(path.join(root, f), 'not a real video');
    }
    env.ctx.config.mediaRoots = [env.dir];
    env.ctx.settings.setTmdbKey('good-key');
    env.ctx.settings.update({ trickplay: false, introDetection: false });
    env.ctx.library.registerJobs();
    env.ctx.jobs.start();
    const res = await env.app.inject({ method: 'POST', url: '/api/libraries', headers: { cookie: env.cookie }, payload: { name: 'TV', type: 'shows', paths: [root] } });
    expect(res.statusCode, res.body).toBe(201);
    libraryId = res.json<{ id: number }>().id;
    await waitIdle(env.ctx);
  });
  afterAll(async () => {
    await env.ctx.jobs.stop();
    await env.close();
    await tmdb.close();
    await new Promise<void>((r) => ids.close(() => r()));
    setAnilistPacing(2500);
    resetAnimeIds();
  });

  const episodes = (tmdbId: number) => {
    const show = env.ctx.db.select().from(items).where(and(eq(items.kind, 'show'), eq(items.tmdbId, tmdbId))).all();
    expect(show, `one show for ${tmdbId}`).toHaveLength(1);
    expect(show[0]!.matchState).toBe('matched');
    return env.ctx.db
      .select()
      .from(items)
      .where(and(eq(items.showId, show[0]!.id), eq(items.kind, 'episode')))
      .all()
      .map((e) => `S${e.seasonNumber}E${e.episodeNumber} ${e.matchState}`)
      .sort();
  };
  const retry = async () => {
    const res = await env.app.inject({ method: 'POST', url: '/api/admin/matching/retry', headers: { cookie: env.cookie } });
    expect(res.statusCode, res.body).toBe(200);
    await waitIdle(env.ctx);
    return res.json<{ count: number }>().count;
  };

  it('finds each show, but not the episodes TMDB couldn’t give', () => {
    expect(episodes(136311)).toEqual(['S1E1 unmatched', 'S1E10 unmatched', 'S1E7 unmatched', 'S1E8 unmatched', 'S2E10 unmatched']);
    expect(episodes(95396)).toEqual(['S1E7 unmatched']);
    expect(episodes(248830)).toEqual(['S2E2 unmatched']);
    expect(episodes(157239)).toEqual(['S1E1 unmatched']);
  });

  it('places anime by TMDB’s episode group, not by an ID list that’s out of date', () => {
    expect(episodes(95479)).toEqual(['S1E36 matched', 'S1E48 matched', 'S1E50 matched']);
  });

  it('Retry asks TMDB again for matched shows with unmatched episodes', async () => {
    for (const s of ['136311/1', '136311/2', '157239/1']) tmdb.missingSeasons.delete(s);
    expect(await retry()).toBeGreaterThanOrEqual(4);
    expect(episodes(136311)).toEqual(['S1E1 matched', 'S1E10 matched', 'S1E7 matched', 'S1E8 matched', 'S2E10 matched']);
    expect(episodes(157239)).toEqual(['S1E1 matched']);
    // TMDB still can't give these two.
    expect(episodes(95396)).toEqual(['S1E7 unmatched']);
    expect(episodes(248830)).toEqual(['S2E2 unmatched']);
  });

  it('a full scan does too, so the nightly scan clears them without anyone pressing Retry', async () => {
    tmdb.missingSeasons.clear();
    const res = await env.app.inject({ method: 'POST', url: `/api/libraries/${libraryId}/scan`, headers: { cookie: env.cookie }, payload: { mode: 'full' } });
    expect(res.statusCode, res.body).toBe(200);
    await waitIdle(env.ctx);
    expect(episodes(95396)).toEqual(['S1E7 matched']);
    // The curly apostrophe in the name is no trouble.
    expect(episodes(248830)).toEqual(['S2E2 matched']);
  });

  it('Retry moves anime episodes an old ID list misplaced back to their file’s numbers, then places them again', async () => {
    // As 1.0.12 left them: numbered on from the ID list's offsets, past the end of TMDB's season.
    const show = env.ctx.db.select().from(items).where(and(eq(items.kind, 'show'), eq(items.tmdbId, 95479))).get()!;
    const wrong: Record<number, number> = { 36: 59, 48: 60, 50: 62 };
    for (const e of env.ctx.db.select().from(items).where(and(eq(items.showId, show.id), eq(items.kind, 'episode'))).all()) {
      const n = wrong[e.episodeNumber!]!;
      env.ctx.db
        .update(items)
        .set({ episodeNumber: n, folderKey: `${show.folderKey}:s1e${n}`, matchState: n === 59 ? 'matched' : 'unmatched', hints: { ...(e.hints as object), animeMapped: true } })
        .where(eq(items.id, e.id))
        .run();
    }
    expect(episodes(95479)).toEqual(['S1E59 matched', 'S1E60 unmatched', 'S1E62 unmatched']);
    await retry();
    expect(episodes(95479)).toEqual(['S1E36 matched', 'S1E48 matched', 'S1E50 matched']);
  });
});
