import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { AnimeDiscoverResponse, ItemDetail } from '@opex/shared';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Ctx } from '../src/context';
import { items } from '../src/db/schema';
import { parseMediaPath } from '../src/library/parser';
import {
  animeByTmdb,
  planCour,
  planFromEpisodeGroup,
  planRenumber,
  reduceAnimeIds,
  resetAnimeIds,
  setAnilistPacing,
  type AnimeEntry,
  type EpisodeNumbers,
} from '../src/metadata/anime';
import { startFakeTmdb, type FakeTmdb } from './fake-tmdb';
import { createTestEnv, type TestEnv } from './helpers';

const ep = (id: number, season: number, episode: number, more: Partial<EpisodeNumbers> = {}): EpisodeNumbers => ({
  id,
  season,
  episode,
  episodeEnd: null,
  absolute: false,
  fixed: false,
  ...more,
});
const entry = (anilistId: number, season: number, offset = 0, type = 'TV'): AnimeEntry => ({ anilistId, type, tmdbTv: 1, season, offset });

describe('anime: names', () => {
  const parse = (f: string) => parseMediaPath(f, 'shows');
  it('reads release numbering, season words and OVAs', () => {
    expect(parse('[SubsPlease] Sousou no Frieren - 12 (1080p) [ABCD1234].mkv')).toMatchObject({ showTitle: 'Sousou no Frieren', season: 1, episode: 12, absolute: true, animeStyle: true });
    expect(parse('One Piece/One Piece - 1100 [1080p].mkv')).toMatchObject({ showTitle: 'One Piece', episode: 1100, absolute: true });
    expect(parse('Mushoku Tensei 2nd Season - 05v2 (1080p).mkv')).toMatchObject({ showTitle: 'Mushoku Tensei', season: 2, episode: 5 });
    expect(parse('Show S2 - 03.mkv')).toMatchObject({ showTitle: 'Show', season: 2, episode: 3 });
    expect(parse('Show/Season 2/Show - 05 - The Return.mkv')).toMatchObject({ season: 2, episode: 5, episodeTitle: 'The Return' });
    expect(parse('Show/Show - OVA 2.mkv')).toMatchObject({ season: 0, episode: 2 });
    expect(parse('[Group] Show OVA [720p].mkv')).toMatchObject({ season: 0, episode: 1 });
  });
  it('leaves years and ordinary names alone', () => {
    expect(parse('Movie Show - 2019.mkv').kind).toBe('ignored');
    const bb = parse('Breaking Bad/Season 1/Breaking.Bad.S01E02.mkv');
    expect(bb).toMatchObject({ season: 1, episode: 2 });
    expect(bb).not.toHaveProperty('absolute');
    expect(bb).not.toHaveProperty('animeStyle');
  });
});

describe('anime: deciding and numbering', () => {
  it('is anime when TMDB says Animation and Japanese', () => {
    expect(animeByTmdb({ genres: [{ id: 16, name: 'Animation' }], original_language: 'ja' })).toBe(true);
    expect(animeByTmdb({ genres: [{ id: 16, name: 'Animation' }], original_language: 'en', origin_country: ['JP'] })).toBe(true);
    expect(animeByTmdb({ genres: [{ id: 16, name: 'Animation' }], original_language: 'en', origin_country: ['US'] })).toBe(false);
    expect(animeByTmdb({ genres: [{ id: 18, name: 'Drama' }], original_language: 'ja' })).toBe(false);
  });

  it('keeps only entries that lead to a TMDB show', () => {
    const list = reduceAnimeIds([
      { type: 'TV', anilist_id: 1, themoviedb_id: { tv: 10 }, season: { tmdb: 3 }, episode_offset: { tmdb: 12 } },
      { type: 'MOVIE', anilist_id: 2, themoviedb_id: {} },
      { type: 'TV', themoviedb_id: { tv: 11 } },
      { type: 'TV', anilist_id: 4, themoviedb_id: { tv: [12, 13] } },
    ]);
    expect(list).toEqual([
      { anilistId: 1, type: 'TV', tmdbTv: 10, season: 3, offset: 12 },
      { anilistId: 4, type: 'TV', tmdbTv: 12, season: null, offset: 0 },
    ]);
  });

  const twoSeasons = [
    { season_number: 0, episode_count: 2 },
    { season_number: 1, episode_count: 12 },
    { season_number: 2, episode_count: 12 },
  ];

  it('counts on through TMDB seasons past the end of season 1', () => {
    const moves = planRenumber([ep(1, 1, 5), ep(2, 1, 15), ep(3, 1, 24), ep(4, 1, 25), ep(5, 1, 13, { episodeEnd: 14 })], twoSeasons, []);
    expect(moves).toEqual([
      { id: 2, season: 2, episode: 3, episodeEnd: null },
      { id: 3, season: 2, episode: 12, episodeEnd: null },
      { id: 5, season: 2, episode: 1, episodeEnd: 2 },
    ]);
  });

  it('puts a release "season" where the ID list says, when TMDB keeps one season', () => {
    const oneSeason = [{ season_number: 1, episode_count: 24 }];
    const entries = [entry(10, 1), entry(11, 1, 12), entry(12, 0, 1, 'OVA')];
    expect(planRenumber([ep(1, 2, 3)], oneSeason, entries)).toEqual([{ id: 1, season: 1, episode: 15, episodeEnd: null }]);
    // Not enough entries, or TMDB has several seasons: left for the admin.
    expect(planRenumber([ep(1, 3, 3)], oneSeason, entries)).toEqual([]);
    expect(planRenumber([ep(1, 3, 3)], twoSeasons, [entry(10, 1), entry(11, 2), entry(12, 2, 6)])).toEqual([]);
  });

  it('leaves locked, already moved, specials and valid numbers alone', () => {
    expect(planRenumber([ep(1, 1, 15, { fixed: true }), ep(2, 0, 9), ep(3, 2, 4)], twoSeasons, [])).toEqual([]);
  });

  it('places seasons TMDB keeps as one through its "Seasons" episode group', () => {
    const oneSeason = [{ season_number: 0, episode_count: 5 }, { season_number: 1, episode_count: 59 }];
    const run = (from: number, n: number, name = `Season ${from}`, order = from) => ({
      name,
      order,
      episodes: Array.from({ length: n }, (_, i) => ({ season_number: 1, episode_number: from === 1 ? i + 1 : from === 2 ? 25 + i : 48 + i, order: i })),
    });
    const group = {
      groups: [
        { name: 'Specials', order: 0, episodes: [{ season_number: 0, episode_number: 1, order: 0 }] },
        run(1, 24),
        run(2, 23),
        { ...run(3, 6, 'Season 3: Part 1'), episodes: run(3, 6).episodes },
        { name: 'Season 3: Part 2', order: 4, episodes: Array.from({ length: 6 }, (_, i) => ({ season_number: 1, episode_number: 54 + i, order: i })) },
      ],
    };
    expect(planFromEpisodeGroup([ep(1, 3, 3), ep(2, 2, 1), ep(3, 3, 8), ep(4, 1, 5), ep(5, 3, 3, { fixed: true }), ep(6, 4, 1)], oneSeason, group)).toEqual([
      { id: 1, season: 1, episode: 50, episodeEnd: null },
      { id: 2, season: 1, episode: 25, episodeEnd: null },
      { id: 3, season: 1, episode: 55, episodeEnd: null },
    ]);
  });

  it('places a cour found by name', () => {
    expect(planCour([ep(1, 1, 3), ep(2, 2, 1), ep(3, 0, 1), ep(4, 1, 5, { fixed: true })], { season: 3, offset: 12 })).toEqual([
      { id: 1, season: 3, episode: 15, episodeEnd: null },
      { id: 2, season: 3, episode: 13, episodeEnd: null },
    ]);
  });
});

// ── The whole way: scan, TMDB, AniList, ID list ───────────────────────────

const MEDIA = [
  { id: 5001, format: 'TV', episodes: 12, seasonYear: 2020, title: { romaji: 'Hoshi no Tabibito', english: 'Star Wanderer', native: '星の旅人' }, synonyms: [] },
  { id: 6001, format: 'TV', episodes: 12, seasonYear: 2022, title: { romaji: 'Kaen no Ken', english: 'Ember Blade', native: null }, synonyms: [] },
  { id: 6002, format: 'TV', episodes: 12, seasonYear: 2023, title: { romaji: 'Kaen no Ken 2nd Season Part 2', english: null, native: null }, synonyms: [] },
];
/** Only the Search page's AniList search (it asks for covers) also finds these, which the ID list doesn't know. */
const SEARCH_ONLY = [
  { id: 8001, format: 'MOVIE', episodes: 1, seasonYear: 2024, title: { romaji: 'Kaen no Ken Gekijouban', english: 'Ember Blade: The Movie', native: null }, synonyms: [] },
  { id: 8002, format: 'OVA', episodes: 2, seasonYear: 2021, title: { romaji: 'Hoshi no Tabibito OVA', english: null, native: null }, synonyms: [] },
].map((m) => ({ ...m, coverImage: { large: `https://s4.anilist.co/file/${m.id}.jpg` }, siteUrl: `https://anilist.co/anime/${m.id}` }));
const ID_LIST = [
  { type: 'TV', anilist_id: 5001, themoviedb_id: { tv: 910003 }, season: { tmdb: 1 } },
  { type: 'TV', anilist_id: 5002, themoviedb_id: { tv: 910003 }, season: { tmdb: 2 } },
  { type: 'TV', anilist_id: 7001, themoviedb_id: { tv: 910004 }, season: { tmdb: 1 } },
  { type: 'TV', anilist_id: 7002, themoviedb_id: { tv: 910004 }, season: { tmdb: 1 }, episode_offset: { tmdb: 12 } },
  { type: 'TV', anilist_id: 6001, themoviedb_id: { tv: 910005 }, season: { tmdb: 1 } },
  { type: 'TV', anilist_id: 6002, themoviedb_id: { tv: 910005 }, season: { tmdb: 2 }, episode_offset: { tmdb: 12 } },
  // A TMDB show the fake TMDB doesn't have.
  { type: 'OVA', anilist_id: 8002, themoviedb_id: { tv: 919999 }, season: { tmdb: 0 } },
];

interface FakeAnime {
  base: string;
  searches: string[];
  rateLimitNext: number;
  close(): Promise<void>;
}

async function startFakeAnime(): Promise<FakeAnime> {
  const state: FakeAnime = { base: '', searches: [], rateLimitNext: 0, close: async () => {} };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      const send = (status: number, data: unknown, headers: Record<string, string> = {}) => {
        res.writeHead(status, { 'content-type': 'application/json', ...headers });
        res.end(JSON.stringify(data));
      };
      if (req.url === '/ids.json') return send(200, ID_LIST);
      if (req.url === '/graphql' && req.method === 'POST') {
        if (state.rateLimitNext > 0) {
          state.rateLimitNext--;
          return send(429, { data: null, errors: [{ message: 'Too Many Requests.', status: 429 }] }, { 'retry-after': '0' });
        }
        const { query, variables } = JSON.parse(body) as { query: string; variables: { q: string } };
        const q = variables.q;
        state.searches.push(q);
        const words = q.toLowerCase().split(/\s+/);
        const pool = query.includes('coverImage') ? [...MEDIA, ...SEARCH_ONLY] : MEDIA;
        const media = pool.filter((m) => words.some((w) => w.length > 2 && JSON.stringify(m.title).toLowerCase().includes(w)));
        return send(200, { data: { Page: { media } } });
      }
      send(404, {});
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  state.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  state.close = () => new Promise<void>((r) => server.close(() => r()));
  return state;
}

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

describe('anime: scan to TMDB numbers', () => {
  let tmdb: FakeTmdb;
  let anime: FakeAnime;
  let env: TestEnv;

  const FILES = [
    'Star Wanderer/[Grp] Star Wanderer - 05 (1080p).mkv',
    'Star Wanderer/[Grp] Star Wanderer - 15 (1080p).mkv',
    'Long Voyage/Long Voyage S2 - 03 (1080p).mkv',
    // TMDB doesn't know these names: AniList and the ID list do.
    '[Grp] Hoshi no Tabibito - 02 (1080p).mkv',
    '[Grp] Kaen no Ken 2nd Season Part 2 - 03 (1080p).mkv',
  ];

  beforeAll(async () => {
    tmdb = await startFakeTmdb();
    anime = await startFakeAnime();
    anime.rateLimitNext = 1;
    setAnilistPacing(0);
    resetAnimeIds();
    env = await createTestEnv({
      tmdbApiBase: tmdb.apiBase,
      tmdbImageBase: tmdb.imageBase,
      anilistApiBase: `${anime.base}/graphql`,
      animeIdsUrl: `${anime.base}/ids.json`,
    });
    const root = path.join(env.dir, 'anime');
    for (const f of FILES) {
      fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      fs.writeFileSync(path.join(root, f), 'not a real video');
    }
    env.ctx.config.mediaRoots = [env.dir];
    env.ctx.settings.setTmdbKey('good-key');
    env.ctx.settings.update({ trickplay: false, introDetection: false });
    env.ctx.library.registerJobs();
    env.ctx.jobs.start();
    const res = await env.app.inject({ method: 'POST', url: '/api/libraries', headers: { cookie: env.cookie }, payload: { name: 'Anime', type: 'shows', paths: [root] } });
    expect(res.statusCode, res.body).toBe(201);
    await waitIdle(env.ctx);
  });
  afterAll(async () => {
    await env.ctx.jobs.stop();
    await env.close();
    await tmdb.close();
    await anime.close();
    setAnilistPacing(2500);
    resetAnimeIds();
  });

  const episodesOf = (tmdbId: number) => {
    const show = env.ctx.db.select().from(items).where(and(eq(items.kind, 'show'), eq(items.tmdbId, tmdbId))).all();
    expect(show, `one show for ${tmdbId}`).toHaveLength(1);
    return {
      show: show[0]!,
      eps: env.ctx.db
        .select()
        .from(items)
        .where(and(eq(items.showId, show[0]!.id), eq(items.kind, 'episode')))
        .all()
        .map((e) => `S${e.seasonNumber}E${e.episodeNumber} ${e.matchState}`)
        .sort(),
    };
  };

  it('counts release numbers on into the next TMDB season, and joins the romaji name to the show', () => {
    const { show, eps } = episodesOf(910003);
    expect(show.animeAuto).toBe(true);
    expect(eps).toEqual(['S1E2 matched', 'S1E5 matched', 'S2E3 matched']);
  });

  it('puts a release season where TMDB keeps it in one season', () => {
    expect(episodesOf(910004).eps).toEqual(['S1E15 matched']);
  });

  it('finds a season part by name and places it in its TMDB season', () => {
    expect(episodesOf(910005).eps).toEqual(['S2E15 matched']);
  });

  it('asks AniList only about names TMDB couldn’t find, and waits out a rate limit', () => {
    expect(anime.searches.some((q) => /hoshi/i.test(q))).toBe(true);
    expect(anime.searches.some((q) => /kaen/i.test(q))).toBe(true);
    expect(anime.searches.some((q) => /star wanderer|long voyage/i.test(q))).toBe(false);
    expect(anime.rateLimitNext).toBe(0);
    expect(fs.existsSync(path.join(env.dir, 'anime-ids.json'))).toBe(true);
  });

  it('lets an admin say a show isn’t anime', async () => {
    const { show } = episodesOf(910003);
    const api = (method: 'GET' | 'PATCH', payload?: object) =>
      env.app.inject({ method, url: `/api/items/${show.id}`, payload, headers: { cookie: env.cookie } });
    expect((await api('GET')).json<ItemDetail>().anime).toEqual({ auto: true, set: null });
    expect((await api('PATCH', { anime: false })).statusCode).toBe(200);
    expect((await api('GET')).json<ItemDetail>().anime).toEqual({ auto: true, set: false });
    await waitIdle(env.ctx);
    // Already moved episodes stay where TMDB has them.
    expect(episodesOf(910003).eps).toEqual(['S1E2 matched', 'S1E5 matched', 'S2E3 matched']);
  });

  it('searches AniList for the Search page: shows the ID list ties to TMDB, and the rest with a link', async () => {
    const search = (q: string) => env.app.inject({ method: 'GET', url: `/api/discover/anime?q=${encodeURIComponent(q)}`, headers: { cookie: env.cookie } });
    const res = await search('Kaen no Ken');
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json<AnimeDiscoverResponse>();
    expect(body.enabled).toBe(true);
    // Both AniList seasons are one TMDB show, which you have.
    expect(body.mapped.map((m) => [m.tmdbId, m.via, m.inLibraryItemId !== null])).toEqual([[910005, 'anilist', true]]);
    expect(body.other).toEqual([
      expect.objectContaining({ anilistId: 8001, title: 'Ember Blade: The Movie', altTitle: 'Kaen no Ken Gekijouban', format: 'MOVIE', posterUrl: 'https://s4.anilist.co/file/8001.jpg', url: 'https://anilist.co/anime/8001' }),
    ]);
    // Asked once: the answer is kept.
    const asked = anime.searches.length;
    expect((await search('kaen no ken')).statusCode).toBe(200);
    expect(anime.searches.length).toBe(asked);
  });

  it('lists a show TMDB can’t describe as an AniList result instead', async () => {
    const res = await env.app.inject({ method: 'GET', url: '/api/discover/anime?q=Hoshi%20no%20Tabibito', headers: { cookie: env.cookie } });
    const body = res.json<AnimeDiscoverResponse>();
    expect(body.mapped.map((m) => m.tmdbId)).toEqual([910003]);
    expect(body.other.map((o) => o.anilistId)).toEqual([8002]);
  });

  it('leaves AniList out of search when "Anime from AniList" is off, or the search is short', async () => {
    const search = (q: string) => env.app.inject({ method: 'GET', url: `/api/discover/anime?q=${encodeURIComponent(q)}`, headers: { cookie: env.cookie } });
    expect((await search('Ka')).json<AnimeDiscoverResponse>()).toEqual({ enabled: false, mapped: [], other: [] });
    env.ctx.settings.update({ animeMetadata: false });
    try {
      const asked = anime.searches.length;
      expect((await search('Hoshi no Tabibito')).json<AnimeDiscoverResponse>().enabled).toBe(false);
      expect(anime.searches.length).toBe(asked);
    } finally {
      env.ctx.settings.update({ animeMetadata: true });
    }
  });
});
