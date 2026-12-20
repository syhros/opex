/**
 * TMDB v3 client: api_key or v4 read-token (Bearer) auth, a global token-bucket
 * rate limit (~40 req / 10 s), 429 handling with Retry-After, and timeouts.
 */
import type { TmdbVideo } from '@opex/shared';
import type { Logger } from 'pino';
import { HttpError } from '../auth/auth';
import type { Ctx } from '../context';

// ── Response shapes (the subset we read) ─────────────────────────────────

export interface TmdbGenre {
  id: number;
  name: string;
}
export interface TmdbImage {
  file_path: string;
  width: number;
  height: number;
  iso_639_1: string | null;
  vote_average?: number;
  vote_count?: number;
}
export interface TmdbImages {
  posters?: TmdbImage[];
  backdrops?: TmdbImage[];
  logos?: TmdbImage[];
  stills?: TmdbImage[];
}
export interface TmdbCast {
  id: number;
  name: string;
  character?: string | null;
  order?: number;
  profile_path?: string | null;
  known_for_department?: string | null;
}
export interface TmdbCrew {
  id: number;
  name: string;
  job?: string | null;
  department?: string | null;
  profile_path?: string | null;
  known_for_department?: string | null;
}
export interface TmdbCredits {
  cast?: TmdbCast[];
  crew?: TmdbCrew[];
}
export interface TmdbSearchMovie {
  id: number;
  title: string;
  original_title?: string;
  release_date?: string;
  overview?: string;
  poster_path?: string | null;
  popularity?: number;
  vote_average?: number;
}
export interface TmdbSearchTv {
  id: number;
  name: string;
  original_name?: string;
  first_air_date?: string;
  overview?: string;
  poster_path?: string | null;
  popularity?: number;
  vote_average?: number;
}
export interface TmdbPaged<T> {
  page: number;
  results: T[];
  total_results: number;
}
export interface TmdbMovie {
  id: number;
  title: string;
  original_title?: string;
  overview?: string | null;
  tagline?: string | null;
  genres?: TmdbGenre[];
  release_date?: string | null;
  runtime?: number | null;
  vote_average?: number | null;
  poster_path?: string | null;
  backdrop_path?: string | null;
  imdb_id?: string | null;
  production_companies?: { id: number; name: string }[];
  belongs_to_collection?: { id: number; name: string } | null;
  credits?: TmdbCredits;
  images?: TmdbImages;
  release_dates?: { results: { iso_3166_1: string; release_dates: { certification: string; type: number }[] }[] };
  external_ids?: { imdb_id?: string | null };
}
export interface TmdbEpisode {
  id: number;
  name: string;
  overview?: string | null;
  air_date?: string | null;
  episode_number: number;
  season_number: number;
  runtime?: number | null;
  still_path?: string | null;
  vote_average?: number | null;
}
export interface TmdbSeason {
  id: number;
  name: string;
  overview?: string | null;
  air_date?: string | null;
  season_number: number;
  poster_path?: string | null;
  episodes?: TmdbEpisode[];
  episode_count?: number;
}
/** One of a show's alternative orders ("Seasons", "Story Arcs", DVD order...). Type 6 is "TV". */
export interface TmdbEpisodeGroupSummary {
  id: string;
  name: string;
  type: number;
  episode_count: number;
  group_count: number;
}
export interface TmdbEpisodeGroup {
  id: string;
  name: string;
  groups: {
    name: string;
    order: number;
    episodes: { season_number: number; episode_number: number; order: number; name?: string }[];
  }[];
}
export interface TmdbTv {
  id: number;
  name: string;
  original_name?: string;
  original_language?: string;
  origin_country?: string[];
  overview?: string | null;
  tagline?: string | null;
  genres?: TmdbGenre[];
  first_air_date?: string | null;
  episode_run_time?: number[];
  vote_average?: number | null;
  poster_path?: string | null;
  backdrop_path?: string | null;
  networks?: { id: number; name: string }[];
  production_companies?: { id: number; name: string }[];
  seasons?: TmdbSeason[];
  credits?: TmdbCredits;
  aggregate_credits?: TmdbCredits;
  images?: TmdbImages;
  content_ratings?: { results: { iso_3166_1: string; rating: string }[] };
  external_ids?: { imdb_id?: string | null; tvdb_id?: number | null };
}
export interface TmdbPerson {
  id: number;
  name: string;
  biography?: string | null;
  birthday?: string | null;
  place_of_birth?: string | null;
  profile_path?: string | null;
  known_for_department?: string | null;
}
export interface TmdbFind {
  movie_results: TmdbSearchMovie[];
  tv_results: TmdbSearchTv[];
}

// ── Rate limiter ─────────────────────────────────────────────────────────

/** Token bucket: `capacity` tokens refilled evenly over `windowMs`. */
export class TokenBucket {
  private tokens: number;
  private last = Date.now();
  private queue: (() => void)[] = [];
  private timer: NodeJS.Timeout | null = null;
  private pausedUntil = 0;
  constructor(
    private readonly capacity: number,
    private readonly windowMs: number,
  ) {
    this.tokens = capacity;
  }
  private refill(): void {
    const now = Date.now();
    const add = ((now - this.last) / this.windowMs) * this.capacity;
    this.tokens = Math.min(this.capacity, this.tokens + add);
    this.last = now;
  }
  /** Stop handing out tokens until `ms` from now (server asked us to back off). */
  pause(ms: number): void {
    this.pausedUntil = Math.max(this.pausedUntil, Date.now() + ms);
    this.tokens = 0;
  }
  take(): Promise<void> {
    return new Promise((resolve) => {
      this.queue.push(resolve);
      this.drain();
    });
  }
  private drain(): void {
    if (this.timer) return;
    this.refill();
    const now = Date.now();
    while (this.queue.length && this.tokens >= 1 && now >= this.pausedUntil) {
      this.tokens -= 1;
      this.queue.shift()!();
    }
    if (this.queue.length) {
      const waitTokens = ((1 - this.tokens) / this.capacity) * this.windowMs;
      const wait = Math.max(5, Math.ceil(Math.max(waitTokens, this.pausedUntil - now)));
      this.timer = setTimeout(() => {
        this.timer = null;
        this.drain();
      }, wait);
    }
  }
}

// ── Client ───────────────────────────────────────────────────────────────

export class TmdbError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface TmdbClientOptions {
  apiBase: string;
  imageBase: string;
  key: () => string | null;
  log: Logger;
  language?: () => string;
  bucket?: TokenBucket;
  timeoutMs?: number;
  maxRetries?: number;
}

/**
 * TMDB's own /top_rated list ranks by average alone, so a new release with a few hundred
 * fans' 9s sits above The Godfather. Ask for the best-rated titles with a vote floor instead.
 */
const TOP_RATED_QUERY = { sort_by: 'vote_average.desc', include_adult: 'false', without_genres: '10767,10763' } as const;

export class TmdbClient {
  readonly bucket: TokenBucket;
  constructor(private readonly opts: TmdbClientOptions) {
    this.bucket = opts.bucket ?? new TokenBucket(40, 10_000);
  }

  get imageBase(): string {
    return this.opts.imageBase.replace(/\/$/, '');
  }
  imageUrl(filePath: string, size = 'original'): string {
    return `${this.imageBase}/${size}${filePath}`;
  }
  hasKey(): boolean {
    return !!this.opts.key();
  }

  /** Low-level GET with auth, rate limit, retries and timeout. */
  async get<T>(
    pathname: string,
    params: Record<string, string | number | undefined> = {},
    opts: { signal?: AbortSignal; key?: string } = {},
  ): Promise<T> {
    const key = opts.key ?? this.opts.key();
    if (!key) throw new TmdbError(401, 'No TMDB API key configured');
    const url = new URL(`${this.opts.apiBase.replace(/\/$/, '')}${pathname}`);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    const headers: Record<string, string> = { Accept: 'application/json' };
    // v4 read access tokens are JWTs ("eyJ…"); v3 keys go in the query string.
    if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`;
    else url.searchParams.set('api_key', key);

    const maxRetries = this.opts.maxRetries ?? 4;
    let lastErr: unknown;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (opts.signal?.aborted) throw new TmdbError(499, 'aborted');
      await this.bucket.take();
      const signals = [AbortSignal.timeout(this.opts.timeoutMs ?? 15_000)];
      if (opts.signal) signals.push(opts.signal);
      let res: Response;
      try {
        res = await fetch(url, { headers, signal: AbortSignal.any(signals) });
      } catch (err) {
        lastErr = err;
        if (opts.signal?.aborted) throw new TmdbError(499, 'aborted');
        await sleep(Math.min(8000, 500 * 2 ** attempt));
        continue;
      }
      if (res.ok) return (await res.json()) as T;
      if (res.status === 429) {
        const ra = Number(res.headers.get('retry-after'));
        const waitMs = Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 60_000) : Math.min(10_000, 1000 * 2 ** attempt);
        this.opts.log.warn({ waitMs, path: pathname }, 'tmdb rate limited');
        this.bucket.pause(waitMs);
        await res.body?.cancel();
        lastErr = new TmdbError(429, 'TMDB rate limit');
        continue;
      }
      if (res.status >= 500) {
        await res.body?.cancel();
        lastErr = new TmdbError(res.status, `TMDB ${res.status}`);
        await sleep(Math.min(8000, 500 * 2 ** attempt));
        continue;
      }
      let message = `TMDB ${res.status}`;
      try {
        const body = (await res.json()) as { status_message?: string };
        if (body.status_message) message = body.status_message;
      } catch {
        // ignore
      }
      throw new TmdbError(res.status, message);
    }
    throw lastErr instanceof Error ? lastErr : new TmdbError(503, 'TMDB unavailable');
  }

  private lang(): string | undefined {
    return this.opts.language?.();
  }
  private imageLangs(): string {
    const l = (this.lang() ?? 'en').split('-')[0];
    return l === 'en' ? 'en,null' : `${l},en,null`;
  }

  /** Validate a key: GET /authentication (v3 key or v4 token). */
  async validateKey(key: string, signal?: AbortSignal): Promise<boolean> {
    try {
      const r = await this.get<{ success?: boolean }>('/authentication', {}, { key, signal });
      return r.success !== false;
    } catch (err) {
      if (err instanceof TmdbError && (err.status === 401 || err.status === 404)) return false;
      throw err;
    }
  }

  searchMovie(query: string, year?: number | null, signal?: AbortSignal) {
    return this.get<TmdbPaged<TmdbSearchMovie>>(
      '/search/movie',
      { query, year: year ?? undefined, include_adult: 'false', language: this.lang() },
      { signal },
    );
  }
  /** TMDB's lists to browse: what's trending this week, popular now, or top rated. */
  movieList(list: 'trending' | 'popular' | 'top_rated', signal?: AbortSignal) {
    if (list === 'top_rated') return this.get<TmdbPaged<TmdbSearchMovie>>('/discover/movie', { ...TOP_RATED_QUERY, 'vote_count.gte': '5000', language: this.lang() }, { signal });
    return this.get<TmdbPaged<TmdbSearchMovie>>(list === 'trending' ? '/trending/movie/week' : `/movie/${list}`, { language: this.lang() }, { signal });
  }
  tvList(list: 'trending' | 'popular' | 'top_rated', signal?: AbortSignal) {
    if (list === 'top_rated') return this.get<TmdbPaged<TmdbSearchTv>>('/discover/tv', { ...TOP_RATED_QUERY, 'vote_count.gte': '1500', language: this.lang() }, { signal });
    return this.get<TmdbPaged<TmdbSearchTv>>(list === 'trending' ? '/trending/tv/week' : `/tv/${list}`, { language: this.lang() }, { signal });
  }
  searchTv(query: string, year?: number | null, signal?: AbortSignal) {
    return this.get<TmdbPaged<TmdbSearchTv>>(
      '/search/tv',
      { query, first_air_date_year: year ?? undefined, include_adult: 'false', language: this.lang() },
      { signal },
    );
  }
  find(imdbId: string, signal?: AbortSignal) {
    return this.get<TmdbFind>(`/find/${encodeURIComponent(imdbId)}`, { external_source: 'imdb_id' }, { signal });
  }
  movie(id: number, signal?: AbortSignal) {
    return this.get<TmdbMovie>(
      `/movie/${id}`,
      {
        append_to_response: 'credits,release_dates,images,external_ids',
        include_image_language: this.imageLangs(),
        language: this.lang(),
      },
      { signal },
    );
  }
  tv(id: number, signal?: AbortSignal) {
    return this.get<TmdbTv>(
      `/tv/${id}`,
      {
        append_to_response: 'credits,content_ratings,images,external_ids',
        include_image_language: this.imageLangs(),
        language: this.lang(),
      },
      { signal },
    );
  }
  /** A film's videos (trailers, teasers…) in your language, English and no language. */
  movieVideos(id: number, signal?: AbortSignal) {
    const l = (this.lang() ?? 'en').split('-')[0];
    return this.get<{ results?: TmdbVideo[] }>(`/movie/${id}/videos`, { include_video_language: l === 'en' ? 'en,null' : `${l},en,null` }, { signal });
  }
  season(tvId: number, season: number, signal?: AbortSignal) {
    return this.get<TmdbSeason>(`/tv/${tvId}/season/${season}`, { language: this.lang() }, { signal });
  }
  episodeGroups(tvId: number, signal?: AbortSignal) {
    return this.get<{ results?: TmdbEpisodeGroupSummary[] }>(`/tv/${tvId}/episode_groups`, {}, { signal });
  }
  episodeGroup(id: string, signal?: AbortSignal) {
    return this.get<TmdbEpisodeGroup>(`/tv/episode_group/${id}`, {}, { signal });
  }
  person(id: number, signal?: AbortSignal) {
    return this.get<TmdbPerson>(`/person/${id}`, { language: this.lang() }, { signal });
  }
  movieImages(id: number, signal?: AbortSignal) {
    return this.get<TmdbImages>(`/movie/${id}/images`, { include_image_language: this.imageLangs() }, { signal });
  }
  tvImages(id: number, signal?: AbortSignal) {
    return this.get<TmdbImages>(`/tv/${id}/images`, { include_image_language: this.imageLangs() }, { signal });
  }
  seasonImages(tvId: number, season: number, signal?: AbortSignal) {
    return this.get<TmdbImages>(`/tv/${tvId}/season/${season}/images`, { include_image_language: this.imageLangs() }, { signal });
  }
  episodeImages(tvId: number, season: number, episode: number, signal?: AbortSignal) {
    return this.get<TmdbImages>(`/tv/${tvId}/season/${season}/episode/${episode}/images`, {}, { signal });
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const clients = new WeakMap<Ctx, TmdbClient>();

/** One client (and one rate-limit bucket) per server context. */
export function getTmdb(ctx: Ctx): TmdbClient {
  let c = clients.get(ctx);
  if (!c) {
    c = new TmdbClient({
      apiBase: ctx.config.tmdbApiBase,
      imageBase: ctx.config.tmdbImageBase,
      key: () => ctx.settings.tmdbKey(),
      language: () => ctx.settings.get().metadataLanguage,
      log: ctx.log.child({ mod: 'tmdb' }),
    });
    clients.set(ctx, c);
  }
  return c;
}

/** Map TMDB failures onto API errors for admin routes. */
export function tmdbHttpError(err: unknown): HttpError {
  if (err instanceof TmdbError) {
    if (err.status === 401) return new HttpError(400, 'tmdb_key', 'The TMDB API key is missing or invalid');
    if (err.status === 404) return new HttpError(404, 'tmdb_not_found', 'Not found on TMDB');
    return new HttpError(502, 'tmdb_error', err.message);
  }
  return new HttpError(502, 'tmdb_error', err instanceof Error ? err.message : 'TMDB request failed');
}
