/**
 * Deterministic mock of the TMDB v3 API subset opex uses, plus the image CDN.
 *
 *   pnpm --filter @opex/tools mock-tmdb      # PORT (default 3999), HOST (default 0.0.0.0)
 *
 * API:    http://host:port/3/...   (TMDB_API_BASE)
 * Images: http://host:port/t/p/... (TMDB_IMAGE_BASE)
 *
 * Any API key works (query `api_key` or `Authorization: Bearer`), except the
 * literal `invalid`. Set MOCK_TMDB_RATE_LIMIT=<requests per 10 s> to get 429s.
 */
import { createHash } from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  COMPANIES,
  type CastSeed,
  type CrewSeed,
  imdbForMovie,
  imdbForPerson,
  imdbForShow,
  MOVIE_GENRES,
  MOVIES,
  type MovieSeed,
  NETWORKS,
  PEOPLE,
  type PersonSeed,
  type SeasonSeed,
  SHOWS,
  type ShowSeed,
  TV_GENRES,
  US_CERT,
} from './data';
import {
  IMAGE_SIZES,
  type ImageEntry,
  imageJson,
  lookupImage,
  registerImage,
  renderImage,
} from './images';

type Json = Record<string, unknown>;

// --- catalogue + artwork ---------------------------------------------------------

interface Art {
  posters: ImageEntry[];
  backdrops: ImageEntry[];
  logos: ImageEntry[];
}

function artFor(kind: 'movie' | 'tv', id: number, title: string, decoy: boolean): Art {
  const key = `${kind}-${id}`;
  if (decoy) {
    return {
      posters: [registerImage('poster', key, title, 0, 'en')],
      backdrops: [registerImage('backdrop', key, title, 0, null)],
      logos: [],
    };
  }
  return {
    posters: [
      registerImage('poster', key, title, 0, 'en'),
      registerImage('poster', key, title, 1, 'en'),
      registerImage('poster', key, title, 2, null),
    ],
    backdrops: [
      registerImage('backdrop', key, title, 0, null),
      registerImage('backdrop', key, title, 1, null),
      registerImage('backdrop', key, title, 2, 'en'),
    ],
    logos: [registerImage('logo', key, title, 0, 'en'), registerImage('logo', key, title, 1, 'en')],
  };
}

const movieArt = new Map(MOVIES.map((m) => [m.id, artFor('movie', m.id, m.title, !!m.decoy)]));
const showArt = new Map(SHOWS.map((s) => [s.id, artFor('tv', s.id, s.name, !!s.decoy)]));
const profileArt = new Map(
  PEOPLE.map((p) => [p.id, registerImage('profile', `person-${p.id}`, p.name, 0, null)]),
);
const companyLogo = new Map(
  [...COMPANIES, ...NETWORKS].map((co) => [
    co.id,
    registerImage('logo', `company-${co.id}`, co.name, 0, null),
  ]),
);
const peopleById = new Map(PEOPLE.map((p) => [p.id, p]));
const moviesById = new Map(MOVIES.map((m) => [m.id, m]));
const showsById = new Map(SHOWS.map((s) => [s.id, s]));

function seasonPoster(show: ShowSeed, n: number): ImageEntry {
  return registerImage('poster', `tv-${show.id}-season-${n}`, show.name, 10 + n, 'en');
}
function stillFor(show: ShowSeed, s: number, e: number): ImageEntry {
  return registerImage('still', `tv-${show.id}-${s}-${e}`, `${show.name} ${s}x${e}`, 0, null);
}
for (const show of SHOWS) {
  for (const season of show.seasons) {
    seasonPoster(show, season.season_number);
    for (const ep of season.episodes) stillFor(show, season.season_number, ep.episode_number);
  }
}

const showIndex = new Map(SHOWS.map((s, i) => [s.id, i]));
const seasonId = (show: ShowSeed, n: number) => 950_000 + showIndex.get(show.id)! * 100 + n;
const episodeId = (show: ShowSeed, s: number, e: number) =>
  960_000 + showIndex.get(show.id)! * 1000 + s * 100 + e;

function creditId(...parts: (string | number)[]): string {
  return createHash('sha1').update(parts.join(':')).digest('hex').slice(0, 24);
}

const year = (date: string) => Number(date.slice(0, 4));
const genreObjs = (ids: number[], list: { id: number; name: string }[]) =>
  ids.map((id) => list.find((g) => g.id === id)!);

// --- JSON builders ---------------------------------------------------------------

function personBase(p: PersonSeed): Json {
  return {
    adult: false,
    gender: p.gender,
    id: p.id,
    known_for_department: p.department,
    name: p.name,
    original_name: p.name,
    popularity: p.popularity,
    profile_path: profileArt.get(p.id)!.file_path,
  };
}

function credits(
  kind: string,
  id: number,
  cast: CastSeed[],
  crew: CrewSeed[],
  createdBy: number[] = [],
): Json {
  return {
    cast: cast.map((c, order) => ({
      ...personBase(peopleById.get(c.person)!),
      ...(kind === 'movie' ? { cast_id: order + 1 } : {}),
      character: c.character,
      credit_id: creditId(kind, id, c.person, c.character),
      order,
    })),
    crew: [
      ...crew.map((c) => ({
        ...personBase(peopleById.get(c.person)!),
        credit_id: creditId(kind, id, c.person, c.job),
        department: c.department,
        job: c.job,
      })),
      ...createdBy.map((pid) => ({
        ...personBase(peopleById.get(pid)!),
        credit_id: creditId(kind, id, pid, 'Creator'),
        department: 'Writing',
        job: 'Creator',
      })),
    ],
  };
}

function company(id: number): Json {
  const co = [...COMPANIES, ...NETWORKS].find((x) => x.id === id)!;
  return {
    id: co.id,
    logo_path: companyLogo.get(co.id)!.file_path,
    name: co.name,
    origin_country: co.origin_country,
  };
}

const COUNTRY_NAMES: Record<string, string> = {
  GB: 'United Kingdom',
  US: 'United States of America',
  IE: 'Ireland',
  NO: 'Norway',
};

function movieSummary(m: MovieSeed): Json {
  const art = movieArt.get(m.id)!;
  return {
    adult: false,
    backdrop_path: art.backdrops[0]?.file_path ?? null,
    genre_ids: m.genres,
    id: m.id,
    original_language: m.original_language,
    original_title: m.original_title ?? m.title,
    overview: m.overview,
    popularity: m.popularity,
    poster_path: art.posters[0]?.file_path ?? null,
    release_date: m.release_date,
    title: m.title,
    video: false,
    vote_average: m.vote_average,
    vote_count: m.vote_count,
  };
}

function showSummary(s: ShowSeed): Json {
  const art = showArt.get(s.id)!;
  return {
    adult: false,
    backdrop_path: art.backdrops[0]?.file_path ?? null,
    genre_ids: s.genres,
    id: s.id,
    origin_country: s.countries,
    original_language: s.original_language,
    original_name: s.name,
    overview: s.overview,
    popularity: s.popularity,
    poster_path: art.posters[0]?.file_path ?? null,
    first_air_date: s.first_air_date,
    name: s.name,
    vote_average: s.vote_average,
    vote_count: s.vote_count,
  };
}

/**
 * Real TMDB filters image lists by language: `include_image_language` if given
 * (`null` = no language), else the request `language` (default en-US → `en`)
 * when images are appended to a detail call. A standalone /images call without
 * either returns everything.
 */
function imageLangFilter(
  q: URLSearchParams,
  appended: boolean,
): ((e: ImageEntry) => boolean) | null {
  const include = q.get('include_image_language');
  let langs: (string | null)[] | null = null;
  if (include)
    langs = include.split(',').map((l) => (l.trim() === 'null' ? null : l.trim().slice(0, 2)));
  else if (q.get('language')) langs = [q.get('language')!.slice(0, 2)];
  else if (appended) langs = ['en'];
  if (!langs) return null;
  const set = langs;
  return (e) => set.includes(e.iso_639_1);
}

function imagesJson(art: Art, q: URLSearchParams, appended: boolean): Json {
  const keep = imageLangFilter(q, appended) ?? (() => true);
  const list = (xs: ImageEntry[]) => xs.filter(keep).map(imageJson);
  return { backdrops: list(art.backdrops), logos: list(art.logos), posters: list(art.posters) };
}

function releaseDates(m: MovieSeed): Json {
  const at = `${m.release_date}T00:00:00.000Z`;
  const rd = (certification: string, type: number, release_date = at) => ({
    certification,
    descriptors: [],
    iso_639_1: '',
    note: '',
    release_date,
    type,
  });
  return {
    results: [
      { iso_3166_1: 'GB', release_dates: [rd(m.cert, 3)] },
      {
        iso_3166_1: 'US',
        release_dates: [
          rd(US_CERT[m.cert], 3),
          rd(US_CERT[m.cert], 4, `${year(m.release_date) + 1}-03-01T00:00:00.000Z`),
        ],
      },
      { iso_3166_1: 'DE', release_dates: [rd('', 3)] },
    ],
  };
}

/** Every other film has a trailer (and a teaser); the rest have none. The key is a real public YouTube video. */
function movieVideos(id: number): Json[] {
  if (id % 2 === 0) return [];
  const v = (type: string, name: string, key: string) => ({ iso_639_1: 'en', iso_3166_1: 'US', name, key, site: 'YouTube', size: 1080, type, official: true, published_at: '2024-01-01T00:00:00.000Z', id: `${id}${type}` });
  return [v('Teaser', 'Teaser', 'YE7VzlLtp-4'), v('Trailer', 'Official Trailer', 'aqz-KE-bpKQ')];
}

function movieExternalIds(m: MovieSeed): Json {
  return {
    imdb_id: imdbForMovie(m.id),
    wikidata_id: null,
    facebook_id: null,
    instagram_id: null,
    twitter_id: null,
  };
}

function appendList(q: URLSearchParams): Set<string> {
  return new Set(
    (q.get('append_to_response') ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

function movieDetail(m: MovieSeed, q: URLSearchParams): Json {
  const art = movieArt.get(m.id)!;
  const out: Json = {
    adult: false,
    backdrop_path: art.backdrops[0]?.file_path ?? null,
    belongs_to_collection: null,
    budget: m.budget,
    genres: genreObjs(m.genres, MOVIE_GENRES),
    homepage: '',
    id: m.id,
    imdb_id: imdbForMovie(m.id),
    origin_country: m.countries.slice(0, 1),
    original_language: m.original_language,
    original_title: m.original_title ?? m.title,
    overview: m.overview,
    popularity: m.popularity,
    poster_path: art.posters[0]?.file_path ?? null,
    production_companies: m.companies.map(company),
    production_countries: m.countries.map((iso) => ({ iso_3166_1: iso, name: COUNTRY_NAMES[iso] })),
    release_date: m.release_date,
    revenue: m.revenue,
    runtime: m.runtime,
    spoken_languages: [{ english_name: 'English', iso_639_1: 'en', name: 'English' }],
    status: 'Released',
    tagline: m.tagline,
    title: m.title,
    video: false,
    vote_average: m.vote_average,
    vote_count: m.vote_count,
  };
  const append = appendList(q);
  if (append.has('credits')) out.credits = credits('movie', m.id, m.cast, m.crew);
  if (append.has('images')) out.images = imagesJson(art, q, true);
  if (append.has('release_dates')) out.release_dates = releaseDates(m);
  if (append.has('external_ids')) out.external_ids = movieExternalIds(m);
  return out;
}

function episodeJson(show: ShowSeed, season: SeasonSeed, i: number, full: boolean): Json {
  const e = season.episodes[i]!;
  const base: Json = {
    air_date: e.air_date,
    episode_number: e.episode_number,
    episode_type:
      i === season.episodes.length - 1 && season.season_number > 0 ? 'finale' : 'standard',
    id: episodeId(show, season.season_number, e.episode_number),
    name: e.name,
    overview: e.overview,
    production_code: '',
    runtime: e.runtime,
    season_number: season.season_number,
    show_id: show.id,
    still_path: stillFor(show, season.season_number, e.episode_number).file_path,
    vote_average:
      Math.round((show.vote_average - 0.3 + ((e.episode_number * 7) % 10) / 15) * 10) / 10,
    vote_count: Math.max(3, Math.round(show.vote_count / 40) - e.episode_number),
  };
  if (!full) return base;
  const director = show.crew.find((c) => c.job === 'Director')?.person ?? show.created_by[0]!;
  const writerId = show.created_by[0] ?? director;
  const crewEntry = (pid: number, job: string, department: string) => ({
    ...personBase(peopleById.get(pid)!),
    credit_id: creditId('episode', base.id as number, pid, job),
    department,
    job,
  });
  return {
    ...base,
    crew: [crewEntry(director, 'Director', 'Directing'), crewEntry(writerId, 'Writer', 'Writing')],
    guest_stars: [],
  };
}

function seasonJson(show: ShowSeed, season: SeasonSeed, q: URLSearchParams): Json {
  const out: Json = {
    _id: creditId('season', show.id, season.season_number),
    air_date: season.air_date,
    episodes: season.episodes.map((_, i) => episodeJson(show, season, i, true)),
    name: season.name,
    overview: season.overview,
    id: seasonId(show, season.season_number),
    poster_path: seasonPoster(show, season.season_number).file_path,
    season_number: season.season_number,
    vote_average: season.season_number === 0 ? 0 : show.vote_average,
  };
  const append = appendList(q);
  if (append.has('credits'))
    out.credits = credits('season', seasonId(show, season.season_number), show.cast, show.crew);
  if (append.has('images')) {
    const keep = imageLangFilter(q, true) ?? (() => true);
    out.images = {
      posters: [seasonPoster(show, season.season_number)].filter(keep).map(imageJson),
    };
  }
  if (append.has('external_ids'))
    out.external_ids = { tvdb_id: show.tvdb_id * 10 + season.season_number };
  return out;
}

function showExternalIds(s: ShowSeed): Json {
  return {
    imdb_id: imdbForShow(s.id),
    freebase_mid: null,
    freebase_id: null,
    tvdb_id: s.tvdb_id,
    tvrage_id: null,
    wikidata_id: null,
    facebook_id: null,
    instagram_id: null,
    twitter_id: null,
  };
}

function showDetail(s: ShowSeed, q: URLSearchParams): Json {
  const art = showArt.get(s.id)!;
  const regular = s.seasons.filter((x) => x.season_number > 0);
  const lastSeason = regular[regular.length - 1]!;
  const lastEp = lastSeason.episodes.length - 1;
  const out: Json = {
    adult: false,
    backdrop_path: art.backdrops[0]?.file_path ?? null,
    created_by: s.created_by.map((pid) => {
      const p = peopleById.get(pid)!;
      return {
        id: p.id,
        credit_id: creditId('tv', s.id, pid, 'Creator'),
        name: p.name,
        original_name: p.name,
        gender: p.gender,
        profile_path: profileArt.get(pid)!.file_path,
      };
    }),
    episode_run_time: s.episode_run_time,
    first_air_date: s.first_air_date,
    genres: genreObjs(s.genres, TV_GENRES),
    homepage: '',
    id: s.id,
    in_production: s.status === 'Returning Series',
    languages: [s.original_language],
    last_air_date: lastSeason.episodes[lastEp]!.air_date,
    last_episode_to_air: episodeJson(s, lastSeason, lastEp, false),
    name: s.name,
    next_episode_to_air: null,
    networks: s.networks.map(company),
    number_of_episodes: regular.reduce((n, x) => n + x.episodes.length, 0),
    number_of_seasons: regular.length,
    origin_country: s.countries,
    original_language: s.original_language,
    original_name: s.name,
    overview: s.overview,
    popularity: s.popularity,
    poster_path: art.posters[0]?.file_path ?? null,
    production_companies: s.companies.map(company),
    production_countries: s.countries.map((iso) => ({ iso_3166_1: iso, name: COUNTRY_NAMES[iso] })),
    seasons: s.seasons.map((x) => ({
      air_date: x.air_date,
      episode_count: x.episodes.length,
      id: seasonId(s, x.season_number),
      name: x.name,
      overview: x.overview,
      poster_path: seasonPoster(s, x.season_number).file_path,
      season_number: x.season_number,
      vote_average: x.season_number === 0 ? 0 : s.vote_average,
    })),
    spoken_languages: [{ english_name: 'English', iso_639_1: 'en', name: 'English' }],
    status: s.status,
    tagline: s.tagline,
    type: 'Scripted',
    vote_average: s.vote_average,
    vote_count: s.vote_count,
  };
  const append = appendList(q);
  if (append.has('credits')) out.credits = credits('tv', s.id, s.cast, s.crew);
  if (append.has('images')) out.images = imagesJson(art, q, true);
  if (append.has('content_ratings')) out.content_ratings = contentRatings(s);
  if (append.has('external_ids')) out.external_ids = showExternalIds(s);
  for (const key of append) {
    const m = /^season\/(\d+)$/.exec(key);
    const season = m && s.seasons.find((x) => x.season_number === Number(m[1]));
    if (season) out[key] = seasonJson(s, season, new URLSearchParams());
  }
  return out;
}

function contentRatings(s: ShowSeed): Json {
  return {
    results: [
      { descriptors: [], iso_3166_1: 'GB', rating: s.rating.GB },
      { descriptors: [], iso_3166_1: 'US', rating: s.rating.US },
    ],
  };
}

function personCredits(p: PersonSeed): { cast: Json[]; crew: Json[] } {
  const cast: Json[] = [];
  const crew: Json[] = [];
  for (const m of MOVIES) {
    m.cast.forEach((c, order) => {
      if (c.person === p.id) {
        cast.push({
          ...movieSummary(m),
          character: c.character,
          credit_id: creditId('movie', m.id, p.id, c.character),
          order,
          media_type: 'movie',
        });
      }
    });
    for (const c of m.crew) {
      if (c.person === p.id) {
        crew.push({
          ...movieSummary(m),
          credit_id: creditId('movie', m.id, p.id, c.job),
          department: c.department,
          job: c.job,
          media_type: 'movie',
        });
      }
    }
  }
  for (const s of SHOWS) {
    const episodes = s.seasons.reduce((n, x) => n + x.episodes.length, 0);
    for (const c of s.cast) {
      if (c.person === p.id) {
        cast.push({
          ...showSummary(s),
          character: c.character,
          credit_id: creditId('tv', s.id, p.id, c.character),
          episode_count: episodes,
          media_type: 'tv',
        });
      }
    }
    for (const c of s.crew) {
      if (c.person === p.id) {
        crew.push({
          ...showSummary(s),
          credit_id: creditId('tv', s.id, p.id, c.job),
          department: c.department,
          episode_count: episodes,
          job: c.job,
          media_type: 'tv',
        });
      }
    }
  }
  return { cast, crew };
}

function personDetail(p: PersonSeed, q: URLSearchParams): Json {
  const out: Json = {
    adult: false,
    also_known_as: [],
    biography: p.biography,
    birthday: p.birthday,
    deathday: null,
    gender: p.gender,
    homepage: null,
    id: p.id,
    imdb_id: imdbForPerson(p.id),
    known_for_department: p.department,
    name: p.name,
    place_of_birth: p.place_of_birth,
    popularity: p.popularity,
    profile_path: profileArt.get(p.id)!.file_path,
  };
  const append = appendList(q);
  const all = append.size ? personCredits(p) : { cast: [], crew: [] };
  if (append.has('combined_credits')) out.combined_credits = all;
  const only = (t: string) => ({
    cast: all.cast.filter((c) => c.media_type === t).map(({ media_type: _m, ...rest }) => rest),
    crew: all.crew.filter((c) => c.media_type === t).map(({ media_type: _m, ...rest }) => rest),
  });
  if (append.has('movie_credits')) out.movie_credits = only('movie');
  if (append.has('tv_credits')) out.tv_credits = only('tv');
  if (append.has('images')) out.images = { profiles: [imageJson(profileArt.get(p.id)!)] };
  if (append.has('external_ids')) {
    out.external_ids = {
      imdb_id: imdbForPerson(p.id),
      wikidata_id: null,
      facebook_id: null,
      instagram_id: null,
      tiktok_id: null,
      twitter_id: null,
      youtube_id: null,
    };
  }
  return out;
}

// --- search ----------------------------------------------------------------------

/** Lower-case, strip accents/punctuation, `&` → and, drop the word "the". */
export function normalizeTitle(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((t) => t && t !== 'the')
    .join(' ');
}

/** Relevance of `title` for `query` in [0, 100]; 0 means no match. */
export function titleScore(query: string, title: string): number {
  const q = normalizeTitle(query);
  const t = normalizeTitle(title);
  if (!q || !t) return 0;
  if (q === t) return 100;
  if (t.startsWith(`${q} `)) return 80;
  if (q.length >= 4 && t.includes(q)) return 70;
  const qt = q.split(' ');
  const tt = t.split(' ');
  const matched = qt.filter((w) =>
    tt.some((x) => x === w || (w.length >= 3 && x.startsWith(w))),
  ).length;
  if (matched === 0) return 0;
  const ratio = matched / Math.max(qt.length, tt.length);
  if (matched === qt.length) return Math.round(40 + 45 * ratio); // all words, other order/extra words
  return ratio >= 0.3 ? Math.round(10 + 30 * ratio) : 0;
}

function searchResults<T extends { popularity: number }>(
  items: T[],
  query: string,
  titleOf: (x: T) => string,
  yearOf: (x: T) => number,
  yearFilter: number | null,
): T[] {
  return items
    .map((x) => ({ x, score: titleScore(query, titleOf(x)) }))
    .filter(({ x, score }) => score > 0 && (yearFilter === null || yearOf(x) === yearFilter))
    .sort((a, b) => b.score - a.score || b.x.popularity - a.x.popularity)
    .map(({ x }) => x);
}

function page(results: Json[], q: URLSearchParams): Json {
  const per = 20;
  const pageNo = Math.max(1, Number(q.get('page') ?? 1) || 1);
  return {
    page: pageNo,
    results: results.slice((pageNo - 1) * per, pageNo * per),
    total_pages: Math.max(1, Math.ceil(results.length / per)),
    total_results: results.length,
  };
}

function intParam(q: URLSearchParams, ...names: string[]): number | null {
  for (const n of names) {
    const v = q.get(n);
    if (v && /^\d{4}$/.test(v)) return Number(v);
  }
  return null;
}

// --- HTTP ------------------------------------------------------------------------

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: Json,
  ) {
    super(String(body.status_message));
  }
}

const notFound = () =>
  new HttpError(404, {
    success: false,
    status_code: 34,
    status_message: 'The resource you requested could not be found.',
  });
const invalidKey = () =>
  new HttpError(401, {
    status_code: 7,
    status_message: 'Invalid API key: You must be granted a valid key.',
    success: false,
  });

function routeApi(p: string, q: URLSearchParams, req: http.IncomingMessage): Json {
  let m: RegExpExecArray | null;
  if (p === '/3/configuration') {
    const proto = (req.headers['x-forwarded-proto'] as string | undefined) ?? 'http';
    const base =
      process.env.MOCK_TMDB_PUBLIC_URL?.replace(/\/$/, '') ??
      `${proto}://${req.headers.host ?? 'localhost'}`;
    return {
      change_keys: [
        'adult',
        'air_date',
        'also_known_as',
        'biography',
        'birthday',
        'cast',
        'crew',
        'images',
        'name',
        'overview',
        'release_dates',
        'runtime',
        'season',
        'title',
      ],
      images: { base_url: `${base}/t/p/`, secure_base_url: `${base}/t/p/`, ...IMAGE_SIZES },
    };
  }
  if (p === '/3/authentication')
    return { success: true, status_code: 1, status_message: 'Success.' };
  if (p === '/3/genre/movie/list') return { genres: MOVIE_GENRES };
  if (p === '/3/genre/tv/list') return { genres: TV_GENRES };
  // Trending this week, popular and top rated: every title, in a plausible order.
  if ((m = /^\/3\/(?:trending\/(movie|tv)\/week|(movie|tv)\/(popular|top_rated)|discover\/(movie|tv))$/.exec(p))) {
    const kind = m[1] ?? m[2] ?? m[4];
    const rank = m[3] === 'top_rated' || (m[4] && q.get('sort_by') === 'vote_average.desc') ? 'vote_average' : 'popularity';
    const byRank = <T extends { popularity: number; vote_average: number }>(xs: T[]) => [...xs].sort((a, b) => b[rank] - a[rank]);
    return page(kind === 'movie' ? byRank(MOVIES).map(movieSummary) : byRank(SHOWS).map(showSummary), q);
  }
  if (p === '/3/search/movie') {
    const y = intParam(q, 'primary_release_year', 'year');
    return page(
      searchResults(
        MOVIES,
        q.get('query') ?? '',
        (x) => x.title,
        (x) => year(x.release_date),
        y,
      ).map(movieSummary),
      q,
    );
  }
  if (p === '/3/search/tv') {
    const y = intParam(q, 'first_air_date_year', 'year');
    return page(
      searchResults(
        SHOWS,
        q.get('query') ?? '',
        (x) => x.name,
        (x) => year(x.first_air_date),
        y,
      ).map(showSummary),
      q,
    );
  }
  if ((m = /^\/3\/movie\/(\d+)(?:\/(credits|images|release_dates|external_ids|videos))?$/.exec(p))) {
    const movie = moviesById.get(Number(m[1]));
    if (!movie) throw notFound();
    switch (m[2]) {
      case 'credits':
        return { id: movie.id, ...credits('movie', movie.id, movie.cast, movie.crew) };
      case 'images':
        return { id: movie.id, ...imagesJson(movieArt.get(movie.id)!, q, false) };
      case 'release_dates':
        return { id: movie.id, ...releaseDates(movie) };
      case 'external_ids':
        return { id: movie.id, ...movieExternalIds(movie) };
      case 'videos':
        return { id: movie.id, results: movieVideos(movie.id) };
      default:
        return movieDetail(movie, q);
    }
  }
  if ((m = /^\/3\/tv\/(\d+)\/season\/(\d+)(?:\/episode\/(\d+))?$/.exec(p))) {
    const show = showsById.get(Number(m[1]));
    const season = show?.seasons.find((x) => x.season_number === Number(m![2]));
    if (!show || !season) throw notFound();
    if (m[3] === undefined) return seasonJson(show, season, q);
    const idx = season.episodes.findIndex((e) => e.episode_number === Number(m![3]));
    if (idx < 0) throw notFound();
    return episodeJson(show, season, idx, true);
  }
  if ((m = /^\/3\/tv\/(\d+)(?:\/(credits|images|content_ratings|external_ids))?$/.exec(p))) {
    const show = showsById.get(Number(m[1]));
    if (!show) throw notFound();
    switch (m[2]) {
      case 'credits':
        return { id: show.id, ...credits('tv', show.id, show.cast, show.crew) };
      case 'images':
        return { id: show.id, ...imagesJson(showArt.get(show.id)!, q, false) };
      case 'content_ratings':
        return { id: show.id, ...contentRatings(show) };
      case 'external_ids':
        return { id: show.id, ...showExternalIds(show) };
      default:
        return showDetail(show, q);
    }
  }
  if ((m = /^\/3\/find\/([^/]+)$/.exec(p))) {
    const ext = decodeURIComponent(m[1]!);
    const source = q.get('external_source');
    const out = {
      movie_results: [] as Json[],
      person_results: [] as Json[],
      tv_results: [] as Json[],
      tv_episode_results: [] as Json[],
      tv_season_results: [] as Json[],
    };
    if (source === 'imdb_id') {
      out.movie_results = MOVIES.filter((x) => imdbForMovie(x.id) === ext).map((x) => ({
        ...movieSummary(x),
        media_type: 'movie',
      }));
      out.tv_results = SHOWS.filter((x) => imdbForShow(x.id) === ext).map((x) => ({
        ...showSummary(x),
        media_type: 'tv',
      }));
      out.person_results = PEOPLE.filter((x) => imdbForPerson(x.id) === ext).map((x) => ({
        ...personBase(x),
        media_type: 'person',
        known_for: [],
      }));
    } else if (source === 'tvdb_id') {
      out.tv_results = SHOWS.filter((x) => String(x.tvdb_id) === ext).map((x) => ({
        ...showSummary(x),
        media_type: 'tv',
      }));
    } else {
      throw new HttpError(400, {
        success: false,
        status_code: 22,
        status_message: 'Invalid parameters: Your request parameters are incorrect.',
      });
    }
    return out;
  }
  if ((m = /^\/3\/person\/(\d+)$/.exec(p))) {
    const person = peopleById.get(Number(m[1]));
    if (!person) throw notFound();
    return personDetail(person, q);
  }
  throw notFound();
}

// Rate-limit bookkeeping (fixed 10 s windows per client).
const WINDOW_MS = 10_000;
const windows = new Map<string, { start: number; count: number }>();

function rateLimit(client: string): {
  limit: number;
  remaining: number;
  reset: number;
  exceeded: boolean;
} {
  const enforced = Number(process.env.MOCK_TMDB_RATE_LIMIT ?? 0);
  const limit = enforced > 0 ? enforced : 40;
  const now = Date.now();
  let w = windows.get(client);
  if (!w || now - w.start >= WINDOW_MS) {
    w = { start: now, count: 0 };
    windows.set(client, w);
  }
  w.count++;
  return {
    limit,
    remaining: Math.max(0, limit - w.count),
    reset: Math.ceil((w.start + WINDOW_MS) / 1000),
    exceeded: enforced > 0 && w.count > enforced,
  };
}

function send(
  res: http.ServerResponse,
  status: number,
  body: Json,
  headers: Record<string, string | number> = {},
) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json;charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Access-Control-Allow-Origin': '*',
    ...headers,
  });
  res.end(res.req.method === 'HEAD' ? undefined : payload);
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://mock');
  const p = url.pathname;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    send(res, 405, { success: false, status_code: 3, status_message: 'Method not allowed.' });
    return;
  }
  if (p === '/__health') {
    send(res, 200, { ok: true, movies: MOVIES.length, shows: SHOWS.length, people: PEOPLE.length });
    return;
  }

  const img = /^\/t\/p\/([a-z0-9]+)(\/[A-Za-z0-9]+\.(?:jpg|png))$/.exec(p);
  if (img) {
    const entry = lookupImage(img[2]!);
    const rendered = entry && renderImage(entry, img[1]!);
    if (!entry || !rendered) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
      return;
    }
    const buf = await rendered;
    res.writeHead(200, {
      'Content-Type': entry.kind === 'logo' ? 'image/png' : 'image/jpeg',
      'Content-Length': buf.length,
      'Cache-Control': 'public, max-age=31536000',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(req.method === 'HEAD' ? undefined : buf);
    return;
  }

  if (!p.startsWith('/3/')) {
    send(res, 404, notFound().body);
    return;
  }
  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '')?.[1]?.trim();
  const key = url.searchParams.get('api_key') ?? bearer;
  const rl = rateLimit(key ?? req.socket.remoteAddress ?? 'anon');
  const rlHeaders = {
    'X-RateLimit-Limit': rl.limit,
    'X-RateLimit-Remaining': rl.remaining,
    'X-RateLimit-Reset': rl.reset,
  };
  if (!key || key === 'invalid') {
    send(res, 401, invalidKey().body, rlHeaders);
    return;
  }
  if (rl.exceeded) {
    send(
      res,
      429,
      {
        success: false,
        status_code: 25,
        status_message: `Your request count (${rl.limit - rl.remaining}) is over the allowed limit of (${rl.limit}).`,
      },
      { ...rlHeaders, 'Retry-After': Math.max(1, rl.reset - Math.floor(Date.now() / 1000)) },
    );
    return;
  }
  try {
    send(res, 200, routeApi(p, url.searchParams, req), rlHeaders);
  } catch (err) {
    if (err instanceof HttpError) send(res, err.status, err.body, rlHeaders);
    else throw err;
  }
}

export function createMockTmdbServer(): http.Server {
  return http.createServer((req, res) => {
    handle(req, res).catch((err: unknown) => {
      console.error(err);
      if (!res.headersSent)
        send(res, 500, { success: false, status_code: 11, status_message: 'Internal error.' });
      else res.destroy();
    });
  });
}

/** Start on `port` (0 = random). Resolves with the base URL and a close function. */
export function startMockTmdb(
  port = 0,
  host = '127.0.0.1',
): Promise<{ server: http.Server; url: string; close: () => Promise<void> }> {
  const server = createMockTmdbServer();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const addr = server.address();
      const actual = typeof addr === 'object' && addr ? addr.port : port;
      const shown = host === '0.0.0.0' ? '127.0.0.1' : host;
      resolve({
        server,
        url: `http://${shown}:${actual}`,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT ?? 3999);
  const host = process.env.HOST ?? '0.0.0.0';
  startMockTmdb(port, host)
    .then(({ url, server }) => {
      console.log(`mock TMDB listening on ${host}:${port} (API ${url}/3, images ${url}/t/p)`);
      const stop = () => server.close(() => process.exit(0));
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
    })
    .catch((err: unknown) => {
      console.error(err);
      process.exit(1);
    });
}
