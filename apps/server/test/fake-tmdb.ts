/**
 * Minimal in-test TMDB v3 fake (same response shapes as the real API / tools/mock-tmdb),
 * covering the ids in tools/fixtures/SPEC.md.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import sharp from 'sharp';

interface Movie {
  id: number;
  title: string;
  year: number;
  imdb?: string;
  cast: number[];
}
export interface Show {
  id: number;
  name: string;
  year: number;
  seasons: Record<number, number>;
  cast: number[];
  /** Anime: Animation, Japanese. */
  anime?: boolean;
}

export const MOVIES: Movie[] = [
  { id: 900001, title: 'Big Buck Test', year: 2008, cast: [920001, 920002, 920003] },
  { id: 900002, title: 'Chroma Peak', year: 2021, cast: [920002, 920004] },
  { id: 900003, title: 'Orbit', year: 2022, cast: [920005, 920001] },
  { id: 900004, title: 'Night Market', year: 2019, cast: [920006] },
  { id: 900005, title: 'Paper Lanterns', year: 2015, cast: [920007] },
  { id: 900006, title: 'The Long Field', year: 2018, cast: [920008] },
  { id: 900007, title: 'Saltwater', year: 2020, cast: [920009] },
  { id: 900008, title: 'Glass Harbor', year: 2017, cast: [920010] },
  { id: 900009, title: 'Quiet Engines', year: 2023, cast: [920011] },
  { id: 900010, title: 'Tidewater', year: 2012, imdb: 'tt0900010', cast: [920012] },
  { id: 900011, title: 'Ember & Ash', year: 2024, cast: [920001, 920012] },
  // Decoys: same titles, other years (year scoring must pick the right one).
  { id: 999001, title: 'Orbit', year: 1999, cast: [] },
  { id: 999002, title: 'Night Market Stories', year: 2019, cast: [] },
  // Matching fallbacks: folder typo, prefix title, TMDB year one off the folder's.
  { id: 900012, title: 'Distant Thunder', year: 2016, cast: [] },
  { id: 900013, title: 'Lantern Keepers II', year: 2010, cast: [] },
  { id: 900014, title: 'Lantern Keepers III: Return to Port', year: 2011, cast: [] },
  { id: 900015, title: 'R7', year: 2025, cast: [] },
];
const SHARED_SHOWS: Show[] = [
  { id: 910001, name: 'Signal Lost', year: 2019, seasons: { 0: 1, 1: 4, 2: 2 }, cast: [920003, 920004] },
  { id: 910002, name: 'Harbour Lights', year: 2016, seasons: { 1: 3 }, cast: [920005] },
  // Anime (test/anime.test.ts): two seasons; one long season; a season in two parts.
  { id: 910003, name: 'Star Wanderer', year: 2020, seasons: { 1: 12, 2: 12 }, cast: [], anime: true },
  { id: 910004, name: 'Long Voyage', year: 2021, seasons: { 1: 24 }, cast: [], anime: true },
  { id: 910005, name: 'Ember Blade', year: 2022, seasons: { 1: 12, 2: 24 }, cast: [], anime: true },
];
export const SHOWS = SHARED_SHOWS;

const norm = (s: string) => s.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();
const person = (id: number) => ({ id, name: `Person ${id - 920000}`, profile_path: `/p${id}.jpg`, known_for_department: 'Acting' });
const img = (p: string, w = 1000, h = 1500, lang: string | null = 'en') => ({ file_path: p, width: w, height: h, iso_639_1: lang, vote_average: 5, vote_count: 10 });

export interface FakeTmdb {
  apiBase: string;
  imageBase: string;
  requests: string[];
  /** Respond 429 (Retry-After: 1) to the next N API requests. */
  rateLimitNext: number;
  /** Seasons ("tvId/season") that answer 404 for now, though the show lists them. */
  missingSeasons: Set<string>;
  /** Paths of list requests (trending, popular, top rated), to check caching. */
  lists: string[];
  close(): Promise<void>;
}

export interface FakeTmdbOptions {
  /** More shows, on top of the shared fixtures. */
  shows?: Show[];
  /** "Seasons" episode groups (type 6) per show: one list of TMDB [season, episode] per release season. */
  episodeGroups?: Record<number, { name: string; seasons: [number, number][][] }[]>;
}

const jpegCache = new Map<string, Buffer>();
async function jpeg(seed: string): Promise<Buffer> {
  let b = jpegCache.get(seed);
  if (!b) {
    let h = 0;
    for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    b = await sharp({ create: { width: 60, height: 90, channels: 3, background: { r: h & 255, g: (h >> 8) & 255, b: (h >> 16) & 255 } } })
      .jpeg()
      .toBuffer();
    jpegCache.set(seed, b);
  }
  return b;
}

export async function startFakeTmdb(validKeys = ['good-key', 'eyJgood.token'], opts: FakeTmdbOptions = {}): Promise<FakeTmdb> {
  const state: FakeTmdb = { apiBase: '', imageBase: '', requests: [], rateLimitNext: 0, missingSeasons: new Set(), lists: [], close: async () => {} };
  const SHOWS = [...SHARED_SHOWS, ...(opts.shows ?? [])];
  const groups = opts.episodeGroups ?? {};
  const server = http.createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://x');
      const send = (code: number, body: unknown, headers: Record<string, string> = {}) => {
        res.writeHead(code, { 'Content-Type': 'application/json', ...headers });
        res.end(JSON.stringify(body));
      };
      if (url.pathname.startsWith('/t/p/')) {
        res.writeHead(200, { 'Content-Type': 'image/jpeg' });
        res.end(await jpeg(url.pathname));
        return;
      }
      const p = url.pathname.replace(/^\/3/, '');
      state.requests.push(`${p}${url.search}`);
      if (state.rateLimitNext > 0) {
        state.rateLimitNext--;
        return send(429, { status_message: 'rate limited' }, { 'Retry-After': '1' });
      }
      const auth = req.headers.authorization?.replace(/^Bearer /, '') ?? url.searchParams.get('api_key');
      if (!auth || !validKeys.includes(auth)) return send(401, { status_code: 7, status_message: 'Invalid API key' });
      let m: RegExpExecArray | null;
      if (p === '/authentication') return send(200, { success: true });
      if ((m = /^\/(movie|tv)\/(\d+)\/videos$/.exec(p))) {
        const id = Number(m[2]);
        const v = (type: string, key: string, lang = 'en', official = true) => ({ iso_639_1: lang, iso_3166_1: 'US', name: `${type} ${key}`, key, site: 'YouTube', size: 1080, type, official, published_at: '2024-01-01T00:00:00.000Z', id: key });
        // Orbit has a teaser, an unofficial trailer and the official one; the others have none.
        if (m[1] === 'tv') return send(200, { id, results: [v('Opening Credits', 'credits1'), v('Trailer', `show${id}`)] });
        return send(200, { id, results: id === 900003 ? [v('Teaser', 'teaser1'), v('Trailer', 'fanmade', 'en', false), v('Trailer', 'official1')] : [] });
      }
      if (p === '/search/movie') {
        const q = norm(url.searchParams.get('query') ?? '');
        const year = Number(url.searchParams.get('year')) || null;
        // Like TMDB's alternative titles, "R7 The Movie" finds "R7".
        const results = MOVIES.filter((x) => q && (norm(x.title).includes(q) || q.startsWith(`${norm(x.title)} `)) && (!year || x.year === year)).map((x) => ({
          id: x.id,
          title: x.title,
          original_title: x.title,
          release_date: `${x.year}-05-01`,
          overview: `About ${x.title}`,
          poster_path: `/poster${x.id}.jpg`,
          popularity: 10,
        }));
        return send(200, { page: 1, results, total_results: results.length, total_pages: 1 });
      }
      if (p === '/search/tv') {
        const q = norm(url.searchParams.get('query') ?? '');
        const year = Number(url.searchParams.get('first_air_date_year')) || null;
        // Like TMDB, a longer query naming the show ("Signal Lost - Dispatches") still finds it.
        const results = SHOWS.filter((x) => q && (norm(x.name).includes(q) || q.startsWith(`${norm(x.name)} `)) && (!year || x.year === year)).map((x) => ({
          id: x.id,
          name: x.name,
          original_name: x.name,
          first_air_date: `${x.year}-01-10`,
          overview: `About ${x.name}`,
          poster_path: `/poster${x.id}.jpg`,
        }));
        return send(200, { page: 1, results, total_results: results.length, total_pages: 1 });
      }
      if ((m = /^\/(?:trending\/(movie|tv)\/week|(movie|tv)\/(popular|top_rated)|discover\/(movie|tv))$/.exec(p))) {
        state.lists.push(p);
        const kind = m[1] ?? m[2] ?? m[4];
        const which = m[4] ? (url.searchParams.get('sort_by') === 'vote_average.desc' ? 'top_rated' : 'discover') : (m[3] ?? 'trending');
        // Each list: a title nobody has, then fixtures (reversed for popular, so the lists differ).
        const movies = [{ id: 990001, title: 'Paper Moons', year: 2026 }, ...MOVIES.slice(0, 3)];
        const shows = [{ id: 991001, name: 'Night Ferry', year: 2026 }, ...SHOWS.slice(0, 2)];
        const order = <T,>(xs: T[]) => (which === 'popular' ? [...xs].reverse() : xs);
        const results =
          kind === 'movie'
            ? order(movies).map((x) => ({ id: x.id, title: x.title, original_title: x.title, release_date: `${x.year}-05-01`, overview: `About ${x.title}`, poster_path: `/poster${x.id}.jpg`, popularity: 10, vote_average: 7.5 }))
            : order(shows).map((x) => ({ id: x.id, name: x.name, original_name: x.name, first_air_date: `${x.year}-01-10`, overview: `About ${x.name}`, poster_path: `/poster${x.id}.jpg`, popularity: 10, vote_average: 8 }));
        return send(200, { page: 1, results, total_results: results.length, total_pages: 1 });
      }
      if ((m = /^\/find\/(tt\d+)$/.exec(p))) {
        const hit = MOVIES.filter((x) => x.imdb === m![1]).map((x) => ({ id: x.id, title: x.title, release_date: `${x.year}-05-01` }));
        return send(200, { movie_results: hit, tv_results: [] });
      }
      if ((m = /^\/movie\/(\d+)(\/images)?$/.exec(p))) {
        const mv = MOVIES.find((x) => x.id === Number(m![1]));
        if (!mv) return send(404, { status_code: 34, status_message: 'The resource you requested could not be found.' });
        const images = {
          posters: [img(`/poster${mv.id}.jpg`), img(`/poster${mv.id}b.jpg`, 1000, 1500, 'fr')],
          backdrops: [img(`/backdrop${mv.id}.jpg`, 1920, 1080, null)],
          logos: [img(`/logo${mv.id}.png`, 800, 300)],
        };
        if (m[2]) return send(200, { id: mv.id, ...images });
        return send(200, {
          id: mv.id,
          title: mv.title,
          original_title: mv.title,
          overview: `About ${mv.title}`,
          tagline: `${mv.title}: the tagline`,
          genres: [{ id: 18, name: 'Drama' }, { id: mv.id % 2 ? 28 : 35, name: mv.id % 2 ? 'Action' : 'Comedy' }],
          release_date: `${mv.year}-05-01`,
          runtime: 95,
          vote_average: 7.25,
          poster_path: `/poster${mv.id}.jpg`,
          backdrop_path: `/backdrop${mv.id}.jpg`,
          imdb_id: mv.imdb ?? `tt${mv.id}`,
          production_companies: [{ id: 1, name: 'Fixture Pictures' }],
          credits: {
            cast: mv.cast.map((pid, i) => ({ ...person(pid), character: `Role ${i + 1}`, order: i })),
            crew: [{ ...person(920012), job: 'Director', department: 'Directing' }],
          },
          release_dates: {
            results: [
              { iso_3166_1: 'US', release_dates: [{ certification: 'PG-13', type: 3 }] },
              { iso_3166_1: 'GB', release_dates: [{ certification: '', type: 1 }, { certification: '12A', type: 3 }] },
            ],
          },
          images,
          external_ids: { imdb_id: mv.imdb ?? `tt${mv.id}` },
        });
      }
      if ((m = /^\/tv\/(\d+)\/episode_groups$/.exec(p))) {
        const id = Number(m[1]);
        const results = (groups[id] ?? []).map((g, i) => ({ id: `${id}-${i}`, name: g.name, type: 6, episode_count: g.seasons.flat().length, group_count: g.seasons.length }));
        return send(200, { id, results });
      }
      if ((m = /^\/tv\/episode_group\/(\d+)-(\d+)$/.exec(p))) {
        const g = groups[Number(m[1])]?.[Number(m[2])];
        if (!g) return send(404, { status_code: 34, status_message: 'not found' });
        return send(200, {
          id: `${m[1]}-${m[2]}`,
          name: g.name,
          groups: g.seasons.map((eps, order) => ({ name: `Season ${order + 1}`, order, episodes: eps.map(([s, e], i) => ({ season_number: s, episode_number: e, order: i })) })),
        });
      }
      if ((m = /^\/tv\/(\d+)\/season\/(\d+)$/.exec(p))) {
        const sh = SHOWS.find((x) => x.id === Number(m![1]));
        const n = Number(m[2]);
        const count = sh?.seasons[n];
        if (!sh || count === undefined || state.missingSeasons.has(`${sh.id}/${n}`)) return send(404, { status_code: 34, status_message: 'not found' });
        return send(200, {
          id: sh.id * 10 + n,
          name: n === 0 ? 'Specials' : `Season ${n}`,
          season_number: n,
          air_date: `${sh.year + Math.max(0, n - 1)}-01-10`,
          poster_path: `/season${sh.id}-${n}.jpg`,
          overview: `Season ${n} of ${sh.name}`,
          episodes: Array.from({ length: count }, (_, i) => ({
            id: sh.id * 1000 + n * 100 + i + 1,
            name: `${sh.name} ${n}x${i + 1}`,
            overview: `Episode ${i + 1}`,
            air_date: `${sh.year + Math.max(0, n - 1)}-0${Math.min(9, i + 1)}-10`,
            episode_number: i + 1,
            season_number: n,
            runtime: 40,
            still_path: `/still${sh.id}-${n}-${i + 1}.jpg`,
            vote_average: 8,
          })),
        });
      }
      if ((m = /^\/tv\/(\d+)(\/images)?$/.exec(p))) {
        const sh = SHOWS.find((x) => x.id === Number(m![1]));
        if (!sh) return send(404, { status_code: 34, status_message: 'not found' });
        const images = { posters: [img(`/poster${sh.id}.jpg`)], backdrops: [img(`/backdrop${sh.id}.jpg`, 1920, 1080, null)], logos: [img(`/logo${sh.id}.png`, 800, 300)] };
        if (m[2]) return send(200, { id: sh.id, ...images });
        return send(200, {
          id: sh.id,
          name: sh.name,
          original_name: sh.name,
          overview: `About ${sh.name}`,
          genres: sh.anime ? [{ id: 16, name: 'Animation' }] : [{ id: 18, name: 'Drama' }],
          original_language: sh.anime ? 'ja' : 'en',
          origin_country: sh.anime ? ['JP'] : ['GB'],
          first_air_date: `${sh.year}-01-10`,
          episode_run_time: [40],
          vote_average: 8.1,
          poster_path: `/poster${sh.id}.jpg`,
          backdrop_path: `/backdrop${sh.id}.jpg`,
          networks: [{ id: 1, name: 'Fixture TV' }],
          production_companies: [],
          created_by: [{ id: 920011, name: 'Person 11', profile_path: null }],
          seasons: Object.entries(sh.seasons).map(([n, c]) => ({ id: sh.id * 10 + Number(n), season_number: Number(n), name: `Season ${n}`, episode_count: c })),
          credits: { cast: sh.cast.map((pid, i) => ({ ...person(pid), character: `Role ${i + 1}`, order: i })), crew: [] },
          content_ratings: { results: [{ iso_3166_1: 'GB', rating: '15' }] },
          images,
          external_ids: { imdb_id: `tt${sh.id}` },
        });
      }
      if ((m = /^\/person\/(\d+)$/.exec(p))) {
        return send(200, { ...person(Number(m[1])), biography: `Bio of ${m[1]}`, birthday: '1980-01-01', place_of_birth: 'London' });
      }
      return send(404, { status_code: 34, status_message: 'not found' });
    })().catch((err: unknown) => {
      res.writeHead(500);
      res.end(String(err));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  state.apiBase = `http://127.0.0.1:${port}/3`;
  state.imageBase = `http://127.0.0.1:${port}/t/p`;
  state.close = () => new Promise<void>((r) => server.close(() => r()));
  return state;
}
