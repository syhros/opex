/**
 * Anime: TMDB stays the main source (artwork, cast, episode titles), but anime is often
 * numbered differently from how TMDB counts it:
 *
 * - Releases count from the start of the show ("Show - 112"), not within a season.
 * - Each cour or part has its own name ("Show Season 3 Part 2 - 03"), which TMDB can't find.
 *   TMDB keeps it as episodes 13–24 of season 3.
 * - TMDB may keep a long show as one season that releases split into "seasons".
 *
 * Two free sources fix that:
 * - The anime ID list from Fribb/anime-lists says which TMDB show, season and episode offset
 *   each AniList entry is. It's downloaded (not shipped: the list carries no licence) and
 *   refreshed weekly.
 * - AniList's GraphQL API finds the entry for a title TMDB doesn't know (romaji names, cour
 *   names). It's free for non-commercial use with no key, at 30 requests a minute for now.
 *   Lookups are paced well under that, and only made for shows TMDB couldn't match.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../context';
import type { TmdbTv } from './tmdb';

/** One AniList entry in the ID list. */
export interface AnimeEntry {
  anilistId: number;
  /** TV, ONA, OVA, SPECIAL, MOVIE, … */
  type: string;
  tmdbTv: number;
  /** The TMDB season it is in (null: the list doesn't say). */
  season: number | null;
  /** Episodes before it in that TMDB season (a second cour starts after the first's). */
  offset: number;
}

/** What an AniList lookup found: the TMDB show, and where this entry's episodes sit in it. */
export interface AnimeMatch {
  anilistId: number;
  title: string;
  tmdbId: number;
  season: number;
  offset: number;
  score: number;
}

/** A show is anime by the admin's say, else by TMDB. */
export function isAnime(item: { anime: boolean | null; animeAuto: boolean }): boolean {
  return item.anime ?? item.animeAuto;
}

/** TMDB's view: Animation, and Japanese or made in Japan. */
export function animeByTmdb(t: Pick<TmdbTv, 'genres' | 'original_language' | 'origin_country'>): boolean {
  const animation = (t.genres ?? []).some((g) => g.id === 16 || /^animation$/i.test(g.name));
  return animation && (t.original_language === 'ja' || (t.origin_country ?? []).includes('JP'));
}

// ── The ID list ──────────────────────────────────────────────────────────

const REFRESH_MS = 7 * 24 * 3600_000;
const FILE = 'anime-ids.json';
let loaded: { at: number; list: AnimeEntry[] } | null = null;
let loading: Promise<AnimeEntry[]> | null = null;

interface RawEntry {
  type?: string;
  anilist_id?: number;
  themoviedb_id?: { tv?: number | number[] };
  season?: { tmdb?: number };
  episode_offset?: { tmdb?: number };
}

/** Only what opex needs from the full list (about 7,000 of its 40,000 entries). */
export function reduceAnimeIds(raw: RawEntry[]): AnimeEntry[] {
  const out: AnimeEntry[] = [];
  for (const r of raw) {
    const tv = Array.isArray(r.themoviedb_id?.tv) ? r.themoviedb_id.tv[0] : r.themoviedb_id?.tv;
    if (!r.anilist_id || !tv) continue;
    out.push({ anilistId: r.anilist_id, type: r.type ?? 'TV', tmdbTv: tv, season: r.season?.tmdb ?? null, offset: r.episode_offset?.tmdb ?? 0 });
  }
  return out;
}

/** The ID list: from memory, else the copy on disk, downloading a fresh one weekly. Empty if neither works. */
export async function animeIds(ctx: Ctx, signal?: AbortSignal): Promise<AnimeEntry[]> {
  if (loaded && Date.now() - loaded.at < REFRESH_MS) return loaded.list;
  loading ??= (async () => {
    const file = path.join(ctx.config.dataDir, FILE);
    let disk: { at: number; list: AnimeEntry[] } | null = null;
    try {
      const st = fs.statSync(file);
      disk = { at: st.mtimeMs, list: JSON.parse(fs.readFileSync(file, 'utf8')) as AnimeEntry[] };
    } catch {
      /* first time */
    }
    if (disk && Date.now() - disk.at < REFRESH_MS) return (loaded = disk).list;
    try {
      const res = await fetch(ctx.config.animeIdsUrl, { signal: signal ?? AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const list = reduceAnimeIds((await res.json()) as RawEntry[]);
      if (!list.length) throw new Error('empty list');
      fs.writeFileSync(file, JSON.stringify(list));
      loaded = { at: Date.now(), list };
      ctx.log.info({ entries: list.length }, 'anime ID list updated');
      return list;
    } catch (err) {
      ctx.log.warn({ err: (err as Error).message }, 'anime ID list download failed');
      // Keep using the old copy, and try again in an hour rather than on every match.
      loaded = { at: Date.now() - REFRESH_MS + 3600_000, list: disk?.list ?? [] };
      return loaded.list;
    }
  })().finally(() => (loading = null));
  return loading;
}

/** Forget the list in memory (tests). */
export function resetAnimeIds(): void {
  loaded = null;
}

// ── AniList ──────────────────────────────────────────────────────────────

export interface AnilistMedia {
  id: number;
  format: string | null;
  episodes: number | null;
  seasonYear: number | null;
  title: { romaji: string | null; english: string | null; native: string | null };
  synonyms: string[];
}

const SEARCH = `query ($q: String) {
  Page(perPage: 8) {
    media(search: $q, type: ANIME) { id format episodes seasonYear title { romaji english native } synonyms }
  }
}`;

/** 30 a minute is the limit for now; one every 2.5 s stays clear of it and of the burst limiter. */
let gapMs = 2500;
let nextAt = 0;
let queue: Promise<unknown> = Promise.resolve();
const cache = new Map<string, { at: number; media: unknown[] }>();
const CACHE_MS = 24 * 3600_000;

/** Tests: no wait between requests. */
export function setAnilistPacing(ms: number): void {
  gapMs = ms;
  nextAt = 0;
  cache.clear();
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (ms <= 0) return resolve();
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => (clearTimeout(t), reject(new Error('aborted'))), { once: true });
  });

async function post<T>(ctx: Ctx, query: string, variables: Record<string, unknown>, signal?: AbortSignal, retried = false): Promise<T | null> {
  await sleep(nextAt - Date.now(), signal);
  nextAt = Date.now() + gapMs;
  const res = await fetch(ctx.config.anilistApiBase, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ query, variables }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000),
  });
  if (res.status === 429 && !retried) {
    // Over the limit: AniList says how long the timeout lasts (a minute at most).
    const ra = res.headers.get('retry-after');
    const wait = Math.min(ra !== null && Number.isFinite(Number(ra)) ? Number(ra) : 60, 90) * 1000;
    nextAt = Date.now() + wait;
    return post<T>(ctx, query, variables, signal, true);
  }
  if (!res.ok) throw new Error(`AniList HTTP ${res.status}`);
  const body = (await res.json()) as { data?: T };
  return body.data ?? null;
}

/** One AniList search at a time (paced), each answer cached for a day. */
function pagedSearch<M>(ctx: Ctx, key: string, query: string, q: string, signal?: AbortSignal): Promise<M[]> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return Promise.resolve(hit.media as M[]);
  const run = queue.then(async () => (await post<{ Page?: { media?: M[] } }>(ctx, query, { q }, signal))?.Page?.media ?? []);
  queue = run.catch(() => undefined);
  return run.then((media) => {
    cache.set(key, { at: Date.now(), media: media as unknown[] });
    return media;
  });
}

/** Search AniList for anime by title (matching a show TMDB couldn't find). */
export function searchAnilist(ctx: Ctx, title: string, signal?: AbortSignal): Promise<AnilistMedia[]> {
  return pagedSearch<AnilistMedia>(ctx, `m:${title.trim().toLowerCase()}`, SEARCH, title, signal);
}

export interface AnilistCard extends AnilistMedia {
  coverImage: { large: string | null } | null;
  siteUrl: string | null;
}

const DISCOVER = `query ($q: String) {
  Page(perPage: 12) {
    media(search: $q, type: ANIME, isAdult: false, sort: SEARCH_MATCH) {
      id format episodes seasonYear title { romaji english native } synonyms coverImage { large } siteUrl
    }
  }
}`;

/** Where AniList's cover images come from (allowed by the pages' Content-Security-Policy). */
export const ANILIST_IMAGE_ORIGIN = 'https://s4.anilist.co';

/** Search AniList for the Search page (titles not in your library), never adult entries. */
export function discoverAnilist(ctx: Ctx, q: string, signal?: AbortSignal): Promise<AnilistCard[]> {
  return pagedSearch<AnilistCard>(ctx, `d:${q.trim().toLowerCase()}`, DISCOVER, q, signal);
}

/** Every name AniList knows a title by. */
export function anilistNames(m: AnilistMedia): string[] {
  return [m.title.english, m.title.romaji, m.title.native, ...(m.synonyms ?? [])].filter((x): x is string => !!x);
}

/**
 * Look a show TMDB couldn't find up on AniList, and use the ID list to get from the AniList
 * entry to the TMDB show (and the season and offset of that entry's episodes in it).
 */
export async function identifyAnime(
  ctx: Ctx,
  titles: { title: string; year: number | null }[],
  similarity: (a: string, b: string) => number,
  signal?: AbortSignal,
): Promise<AnimeMatch | null> {
  if (!ctx.settings.get().animeMetadata) return null;
  const ids = await animeIds(ctx, signal);
  if (!ids.length) return null;
  const byAnilist = new Map(ids.map((e) => [e.anilistId, e]));
  let best: AnimeMatch | null = null;
  for (const { title, year } of titles.slice(0, 3)) {
    let media: AnilistMedia[];
    try {
      media = await searchAnilist(ctx, title, signal);
    } catch (err) {
      ctx.log.warn({ err: (err as Error).message, title }, 'AniList search failed');
      return best;
    }
    for (const m of media) {
      const entry = byAnilist.get(m.id);
      if (!entry || entry.season === null) continue;
      let score = Math.max(0, ...anilistNames(m).map((n) => similarity(title, n)));
      if (year && m.seasonYear && Math.abs(year - m.seasonYear) > 1) score -= 0.15;
      if (!best || score > best.score) {
        best = { anilistId: m.id, title: m.title.english ?? m.title.romaji ?? title, tmdbId: entry.tmdbTv, season: entry.season, offset: entry.offset, score };
      }
    }
    if (best && best.score >= 0.95) break;
  }
  return best;
}

// ── Renumbering ──────────────────────────────────────────────────────────

export interface EpisodeNumbers {
  id: number;
  season: number;
  episode: number;
  episodeEnd: number | null;
  /** Counted from the start of the show ("Show - 112"). */
  absolute: boolean;
  /** Already renumbered (or numbered by hand): left alone. */
  fixed: boolean;
}

export interface EpisodeMove {
  id: number;
  season: number;
  episode: number;
  episodeEnd: number | null;
}

function moveTo(ep: EpisodeNumbers, season: number, episode: number): EpisodeMove | null {
  if (season === ep.season && episode === ep.episode) return null;
  return { id: ep.id, season, episode, episodeEnd: ep.episodeEnd !== null ? ep.episodeEnd + (episode - ep.episode) : null };
}

/**
 * Episodes of an anime show whose numbers TMDB doesn't have, put where TMDB has them:
 * - past the end of season 1 (or counted from the start): counted on through TMDB's seasons;
 * - a season TMDB doesn't have, when TMDB keeps the show as one season: the ID list's Nth
 *   TV entry for the show says where that "season" starts.
 * Anything else is left for the admin.
 */
export function planRenumber(eps: EpisodeNumbers[], tmdbSeasons: { season_number: number; episode_count?: number }[], entries: AnimeEntry[]): EpisodeMove[] {
  const counts = new Map<number, number>();
  for (const s of tmdbSeasons) if (s.season_number >= 1 && (s.episode_count ?? 0) > 0) counts.set(s.season_number, s.episode_count!);
  const order = [...counts.keys()].sort((a, b) => a - b);
  const tv = entries
    .filter((e) => (e.type === 'TV' || e.type === 'ONA') && e.season !== null && e.season >= 1)
    .sort((a, b) => a.season! - b.season! || a.offset - b.offset);
  const moves: EpisodeMove[] = [];
  for (const ep of eps) {
    if (ep.fixed || ep.season < 1) continue;
    const have = counts.get(ep.season);
    if (have !== undefined && ep.episode <= have) continue;
    let m: EpisodeMove | null = null;
    if (ep.season === 1 || ep.absolute) {
      let n = ep.episode;
      for (const s of order) {
        const c = counts.get(s)!;
        if (n <= c) {
          m = moveTo(ep, s, n);
          break;
        }
        n -= c;
      }
    } else if (have === undefined && order.length === 1 && tv.length >= ep.season) {
      const e = tv[ep.season - 1]!;
      m = moveTo(ep, e.season!, e.offset + ep.episode);
    }
    if (m) moves.push(m);
  }
  return moves;
}

/** Episodes numbered past what TMDB has: a season it doesn't list, or more episodes than it holds. */
export function unplaced(eps: EpisodeNumbers[], tmdbSeasons: { season_number: number; episode_count?: number }[]): EpisodeNumbers[] {
  const counts = new Map(tmdbSeasons.map((s) => [s.season_number, s.episode_count ?? 0]));
  return eps.filter((ep) => !ep.fixed && ep.season >= 1 && ep.episode > (counts.get(ep.season) ?? 0));
}

/**
 * A season TMDB doesn't have, found through one of its "Seasons" episode groups: TMDB keeps
 * Jujutsu Kaisen as one 59-episode season, and its group says release season 3 starts at 1x48.
 * Groups named "Season 3: Part 1" and "...Part 2" make one season, in order.
 */
export function planFromEpisodeGroup(
  eps: EpisodeNumbers[],
  tmdbSeasons: { season_number: number; episode_count?: number }[],
  group: { groups: { name: string; order: number; episodes: { season_number: number; episode_number: number; order: number }[] }[] },
): EpisodeMove[] {
  const bySeason = new Map<number, { season_number: number; episode_number: number }[]>();
  for (const g of [...group.groups].sort((a, b) => a.order - b.order)) {
    const list = [...g.episodes].sort((a, b) => a.order - b.order);
    if (!list.length || list.every((e) => e.season_number === 0)) continue;
    const named = /season\s*(\d+)/i.exec(g.name);
    const n = named ? Number(named[1]) : g.order;
    if (n < 1) continue;
    bySeason.set(n, [...(bySeason.get(n) ?? []), ...list]);
  }
  const moves: EpisodeMove[] = [];
  for (const ep of unplaced(eps, tmdbSeasons)) {
    const at = bySeason.get(ep.season)?.[ep.episode - 1];
    if (!at) continue;
    const m = moveTo(ep, at.season_number, at.episode_number);
    if (m) moves.push(m);
  }
  return moves;
}

/** Episodes of a show found by its cour's name: where that cour sits in the TMDB show. */
export function planCour(eps: EpisodeNumbers[], match: { season: number; offset: number }): EpisodeMove[] {
  const moves: EpisodeMove[] = [];
  for (const ep of eps) {
    if (ep.fixed || ep.season < 1) continue;
    const m = moveTo(ep, match.season, match.offset + ep.episode);
    if (m) moves.push(m);
  }
  return moves;
}
