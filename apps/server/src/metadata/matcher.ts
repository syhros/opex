/**
 * TMDB matching and metadata application.
 *
 * - Auto-match: `{tmdb-…}` hint → direct; `[imdbid-…]` → /find; else search with
 *   title similarity + year scoring. Below MATCH_THRESHOLD the item is `unmatched`.
 * - Locked items (`match_state = locked`) keep their TMDB id; auto jobs only fill
 *   in new seasons/episodes for them.
 * - Fields edited by an admin (hints.userEdited) and hand-picked artwork
 *   (hints.userArtwork) survive refreshes.
 */
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { MatchCandidate } from '@opex/shared';
import type { Ctx } from '../context';
import {
  itemImages,
  itemPeople,
  items,
  libraries,
  mediaFiles,
  people,
  playlistEntries,
  userItemState,
  watchlist,
  type Item,
} from '../db/schema';
import { reindexItems, reindexPeople } from '../services/search-index';
import { adoptWantedTitles } from '../services/watchlist';
import path from 'node:path';
import { applyLocalMetadata } from '../library/localmeta';
import { looksLikeAnimeRelease, matchEpisode, normalizeTitleKey, parseMediaPath, parseName, sortTitleOf, type NameParse } from '../library/parser';
import { isWithin, relPath } from '../library/paths';
import { animeByTmdb, animeIds, identifyAnime, planCour, planFromEpisodeGroup, planRenumber, unplaced, type AnimeMatch, type EpisodeMove, type EpisodeNumbers } from './anime';
import { enqueueArtwork, upsertImage, type ImageType } from './artwork';
import {
  getTmdb,
  TmdbError,
  type TmdbCredits,
  type TmdbImage,
  type TmdbImages,
  type TmdbMovie,
  type TmdbEpisode,
  type TmdbSeason,
  type TmdbTv,
} from './tmdb';

export const MATCH_THRESHOLD = 0.6;
export const LOW_CONFIDENCE = 0.8;
/** Below MATCH_THRESHOLD: a spin-off's parent show stays a manual choice in Fix match. */
const SPIN_OFF_SCORE = 0.5;

export interface ItemHints {
  title?: string;
  year?: number | null;
  tmdbId?: number;
  imdbId?: string;
  tvdbId?: number;
  userEdited?: string[];
  userArtwork?: Partial<Record<'poster' | 'backdrop' | 'logo', string>>;
  [k: string]: unknown;
}

/** reidentify: search TMDB again even for a matched item; switch only to a clearly better match. */
export type MatchMode = 'auto' | 'refresh' | 'manual' | 'reidentify';

export interface MatchOptions {
  mode?: MatchMode;
  /** Manual match target. */
  tmdbId?: number;
  lock?: boolean;
  signal?: AbortSignal;
}

const iso = () => new Date().toISOString();

// ── Similarity ───────────────────────────────────────────────────────────

function bigrams(s: string): Map<string, number> {
  const m = new Map<string, number>();
  const t = s.replace(/\s+/g, ' ');
  for (let i = 0; i < t.length - 1; i++) {
    const g = t.slice(i, i + 2);
    m.set(g, (m.get(g) ?? 0) + 1);
  }
  return m;
}

/** Dice coefficient on character bigrams of normalised titles (0..1). */
export function titleSimilarity(a: string, b: string): number {
  const x = normalizeTitleKey(a);
  const y = normalizeTitleKey(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  // Ignore a leading article difference ("The Avengers" vs "Avengers").
  const strip = (s: string) => s.replace(/^(the|a|an) /, '');
  if (strip(x) === strip(y)) return 0.97;
  const ax = bigrams(x);
  const by = bigrams(y);
  let inter = 0;
  for (const [g, n] of ax) inter += Math.min(n, by.get(g) ?? 0);
  const total = x.length - 1 + (y.length - 1);
  return total > 0 ? (2 * inter) / total : 0;
}

export function yearScore(wanted: number | null | undefined, actual: number | null): number {
  if (!wanted) return 0.6;
  if (!actual) return 0.4;
  const d = Math.abs(wanted - actual);
  return d === 0 ? 1 : d === 1 ? 0.75 : d === 2 ? 0.3 : 0;
}

/**
 * One title is the other plus whole words at the start or end: "Z3" / "Z3 The Return",
 * "Q7" / "Q7 The Movie", "The Ferryman Tapes" / "The Hollow Dead The Ferryman Tapes".
 */
export function titleContains(a: string, b: string): boolean {
  const x = normalizeTitleKey(a);
  const y = normalizeTitleKey(b);
  if (!x || !y || x === y) return false;
  const [short, long] = x.length < y.length ? [x, y] : [y, x];
  return long.startsWith(`${short} `) || long.endsWith(` ${short}`);
}

/**
 * A show folder named "<Show> - <Subtitle>" is a spin-off of <Show> (webisodes, a mini-series),
 * not <Show> itself: "Fear the Hollow Dead - Flight 77" isn't "Fear the Hollow Dead". TMDB's
 * search still returns the parent show for it, and matching that merges the spin-off into it.
 */
export function isSpinOffTitle(local: string, candidate: string): boolean {
  const want = normalizeTitleKey(candidate);
  if (!want || normalizeTitleKey(local) === want) return false;
  // Every "Show - Subtitle" / "Show: Subtitle" split of the local title.
  const sep = /\s+[-–—]\s+|:\s+/g;
  let m: RegExpExecArray | null;
  while ((m = sep.exec(local))) {
    const rest = normalizeTitleKey(local.slice(m.index + m[0].length));
    if (rest && normalizeTitleKey(local.slice(0, m.index)) === want) return true;
  }
  return false;
}

export function scoreCandidate(title: string, year: number | null | undefined, c: { title: string; originalTitle?: string; year: number | null }, rank: number): number {
  let sim = Math.max(titleSimilarity(title, c.title), c.originalTitle ? titleSimilarity(title, c.originalTitle) : 0);
  const ys = yearScore(year, c.year);
  // A prefix/subtitle difference is only trusted together with an exact year.
  if (ys === 1 && (titleContains(title, c.title) || (c.originalTitle ? titleContains(title, c.originalTitle) : false))) sim = Math.max(sim, 0.85);
  const s = sim * 0.72 + ys * 0.25 + (rank === 0 ? 0.03 : 0);
  return Math.round(Math.min(1, s) * 1000) / 1000;
}

const yearOf = (d: string | null | undefined): number | null => {
  const y = d ? Number(d.slice(0, 4)) : NaN;
  return Number.isFinite(y) && y > 1800 ? y : null;
};

// ── Search ───────────────────────────────────────────────────────────────

export async function searchCandidates(
  ctx: Ctx,
  kind: 'movie' | 'show',
  query: string,
  year: number | null | undefined,
  signal?: AbortSignal,
  /** false: search every year but still score by `year` (TMDB's year can be one off). */
  filterByYear = true,
): Promise<MatchCandidate[]> {
  const tmdb = getTmdb(ctx);
  const posterUrl = (p: string | null | undefined) => (p ? tmdb.imageUrl(p, 'w342') : null);
  const filterYear = filterByYear ? year : null;
  if (kind === 'movie') {
    let r = await tmdb.searchMovie(query, filterYear, signal);
    if (!r.results.length && filterYear) r = await tmdb.searchMovie(query, null, signal);
    return r.results
      .slice(0, 20)
      .map((m, i) => {
        const y = yearOf(m.release_date);
        return {
          tmdbId: m.id,
          kind: 'movie' as const,
          title: m.title,
          year: y,
          overview: m.overview ?? null,
          posterUrl: posterUrl(m.poster_path),
          score: scoreCandidate(query, year, { title: m.title, originalTitle: m.original_title, year: y }, i),
        };
      })
      .sort((a, b) => b.score - a.score);
  }
  let r = await tmdb.searchTv(query, filterYear, signal);
  if (!r.results.length && filterYear) r = await tmdb.searchTv(query, null, signal);
  return r.results
    .slice(0, 20)
    .map((t, i) => {
      const y = yearOf(t.first_air_date);
      return {
        tmdbId: t.id,
        kind: 'show' as const,
        title: t.name,
        year: y,
        overview: t.overview ?? null,
        posterUrl: posterUrl(t.poster_path),
        score: Math.min(
          scoreCandidate(query, year, { title: t.name, originalTitle: t.original_name, year: y }, i),
          isSpinOffTitle(query, t.name) ? SPIN_OFF_SCORE : 1,
        ),
      };
    })
    .sort((a, b) => b.score - a.score);
}

// ── Helpers ──────────────────────────────────────────────────────────────

function getItem(ctx: Ctx, id: number): Item | undefined {
  return ctx.db.select().from(items).where(eq(items.id, id)).get();
}

function hintsOf(item: Item): ItemHints {
  return (item.hints ?? {}) as ItemHints;
}

/** Top-level item (movie or show) for any item. */
export function rootItemOf(ctx: Ctx, item: Item): Item {
  if (item.kind === 'movie' || item.kind === 'show') return item;
  const showId = item.showId ?? item.parentId;
  const show = showId ? getItem(ctx, showId) : undefined;
  return show ?? item;
}

export function pickImage(list: TmdbImage[] | undefined, lang: string): TmdbImage | null {
  if (!list?.length) return null;
  const l = lang.split('-')[0];
  const score = (i: TmdbImage) =>
    (i.iso_639_1 === l ? 3 : i.iso_639_1 === 'en' ? 2 : i.iso_639_1 === null ? 1 : 0) * 1000 + (i.vote_average ?? 0) * 10 + (i.vote_count ?? 0) / 1000;
  return [...list].sort((a, b) => score(b) - score(a))[0] ?? null;
}

export function certificationFromMovie(m: TmdbMovie, region: string): string | null {
  const results = m.release_dates?.results ?? [];
  for (const r of [region, 'US']) {
    const entry = results.find((x) => x.iso_3166_1 === r);
    if (!entry) continue;
    const sorted = [...entry.release_dates].sort((a, b) => (a.type === 3 ? -1 : b.type === 3 ? 1 : a.type - b.type));
    const c = sorted.find((d) => d.certification?.trim());
    if (c) return c.certification.trim();
  }
  return null;
}

export function certificationFromTv(t: TmdbTv, region: string): string | null {
  const results = t.content_ratings?.results ?? [];
  for (const r of [region, 'US']) {
    const c = results.find((x) => x.iso_3166_1 === r && x.rating?.trim());
    if (c) return c.rating.trim();
  }
  return null;
}

const CREW_JOBS = new Set([
  'Director',
  'Screenplay',
  'Writer',
  'Story',
  'Novel',
  'Creator',
  'Producer',
  'Executive Producer',
  'Original Music Composer',
  'Director of Photography',
  'Editor',
]);

interface PeopleResult {
  personIds: number[];
  imageIds: number[];
  detailIds: number[];
}

/** Upsert people and replace the item's credits. */
function applyCredits(ctx: Ctx, itemId: number, credits: TmdbCredits | undefined, creators: { id: number; name: string; profile_path?: string | null }[] = []): PeopleResult {
  const out: PeopleResult = { personIds: [], imageIds: [], detailIds: [] };
  const cast = (credits?.cast ?? []).slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).slice(0, 20);
  const crewAll = [
    ...creators.map((c) => ({ ...c, job: 'Creator', known_for_department: 'Writing' })),
    ...(credits?.crew ?? []).filter((c) => c.job && CREW_JOBS.has(c.job)),
  ];
  const seenCrew = new Set<string>();
  const crew = crewAll.filter((c) => {
    const k = `${c.id}:${c.job}`;
    if (seenCrew.has(k)) return false;
    seenCrew.add(k);
    return true;
  }).slice(0, 20);

  const upsertPerson = (p: { id: number; name: string; profile_path?: string | null; known_for_department?: string | null }): number => {
    let profileId: number | null = null;
    if (p.profile_path) {
      profileId = upsertImage(ctx, { type: 'profile', sourcePath: p.profile_path });
      out.imageIds.push(profileId);
    }
    const existing = ctx.db.select().from(people).where(eq(people.tmdbId, p.id)).get();
    if (existing) {
      ctx.db
        .update(people)
        .set({ name: p.name, profileImageId: profileId ?? existing.profileImageId, knownFor: p.known_for_department ?? existing.knownFor })
        .where(eq(people.id, existing.id))
        .run();
      if (!existing.detailsFetchedAt) out.detailIds.push(existing.id);
      return existing.id;
    }
    const row = ctx.db
      .insert(people)
      .values({ tmdbId: p.id, name: p.name, profileImageId: profileId, knownFor: p.known_for_department ?? null })
      .returning({ id: people.id })
      .get();
    out.detailIds.push(row.id);
    return row.id;
  };

  ctx.db.$client.transaction(() => {
    ctx.db.delete(itemPeople).where(eq(itemPeople.itemId, itemId)).run();
    cast.forEach((c, i) => {
      const pid = upsertPerson(c);
      out.personIds.push(pid);
      ctx.db.insert(itemPeople).values({ itemId, personId: pid, kind: 'cast', character: c.character || null, ord: i }).run();
    });
    crew.forEach((c, i) => {
      const pid = upsertPerson(c);
      out.personIds.push(pid);
      ctx.db.insert(itemPeople).values({ itemId, personId: pid, kind: 'crew', job: c.job ?? null, ord: i }).run();
    });
  })();
  // Only fetch biographies for the most visible people.
  const visible = new Set(out.personIds.slice(0, 10));
  out.detailIds = out.detailIds.filter((id) => visible.has(id));
  return out;
}

/** Link artwork to an item (poster/backdrop/logo/still), respecting admin choices. */
function applyArtwork(
  ctx: Ctx,
  item: Item,
  set: Partial<Record<'poster' | 'backdrop' | 'logo' | 'still', TmdbImage | { file_path: string; width?: number; height?: number; iso_639_1?: string | null } | null>>,
): { patch: Partial<Item>; imageIds: number[] } {
  const hints = hintsOf(item);
  const patch: Partial<Item> = {};
  const imageIds: number[] = [];
  const col = { poster: 'posterId', backdrop: 'backdropId', logo: 'logoId', still: 'stillId' } as const;
  for (const [type, img] of Object.entries(set) as [keyof typeof col, TmdbImage | null | undefined][]) {
    if (!img?.file_path) continue;
    if (type !== 'still' && hints.userArtwork?.[type]) continue;
    const id = upsertImage(ctx, {
      type: type as ImageType,
      sourcePath: img.file_path,
      width: img.width ?? null,
      height: img.height ?? null,
      language: img.iso_639_1 ?? null,
    });
    imageIds.push(id);
    patch[col[type]] = id;
    ctx.db.insert(itemImages).values({ itemId: item.id, imageId: id }).onConflictDoNothing().run();
  }
  return { patch, imageIds };
}

/** Drop fields the admin edited by hand. */
function respectEdits(item: Item, patch: Partial<Item>): Partial<Item> {
  const edited = new Set(hintsOf(item).userEdited ?? []);
  const out: Partial<Item> = { ...patch };
  for (const k of Object.keys(out) as (keyof Item)[]) if (edited.has(k)) delete out[k];
  if (edited.has('title')) delete out.sortTitle;
  return out;
}

// ── Merging duplicates (keeps watch history on replaced files) ───────────

function moveUserRefs(ctx: Ctx, fromId: number, intoId: number): void {
  const sqlite = ctx.db.$client;
  sqlite.prepare('INSERT OR IGNORE INTO user_item_state (user_id, item_id, position_s, duration_s, watched, watched_at, play_count, last_played_at, hidden_from_continue, updated_at) SELECT user_id, ?, position_s, duration_s, watched, watched_at, play_count, last_played_at, hidden_from_continue, updated_at FROM user_item_state WHERE item_id = ?').run(intoId, fromId);
  ctx.db.delete(userItemState).where(eq(userItemState.itemId, fromId)).run();
  sqlite.prepare('INSERT OR IGNORE INTO watchlist (user_id, item_id, added_at) SELECT user_id, ?, added_at FROM watchlist WHERE item_id = ?').run(intoId, fromId);
  ctx.db.delete(watchlist).where(eq(watchlist.itemId, fromId)).run();
  ctx.db.update(playlistEntries).set({ itemId: intoId }).where(eq(playlistEntries.itemId, fromId)).run();
  ctx.db.update(mediaFiles).set({ itemId: intoId }).where(eq(mediaFiles.itemId, fromId)).run();
}

/**
 * Merge item `fromId` into `intoId` (same kind). Files, watch state, watchlist and
 * playlist entries move to the surviving item; for shows, seasons/episodes are
 * merged by number. Returns the ids that were deleted.
 */
export function mergeItems(ctx: Ctx, fromId: number, intoId: number): number[] {
  const deleted: number[] = [];
  const from = getItem(ctx, fromId);
  const into = getItem(ctx, intoId);
  if (!from || !into || from.id === into.id || from.kind !== into.kind) return deleted;
  ctx.db.$client.transaction(() => {
    if (from.kind === 'show') {
      const fromSeasons = ctx.db.select().from(items).where(and(eq(items.parentId, from.id), eq(items.kind, 'season'))).all();
      for (const s of fromSeasons) {
        const target = ctx.db
          .select()
          .from(items)
          .where(and(eq(items.parentId, into.id), eq(items.kind, 'season'), eq(items.seasonNumber, s.seasonNumber ?? -1)))
          .get();
        if (!target) {
          ctx.db.update(items).set({ parentId: into.id, showId: into.id }).where(eq(items.id, s.id)).run();
          ctx.db.update(items).set({ showId: into.id }).where(eq(items.parentId, s.id)).run();
          continue;
        }
        const eps = ctx.db.select().from(items).where(eq(items.parentId, s.id)).all();
        for (const e of eps) {
          const te = ctx.db
            .select()
            .from(items)
            .where(and(eq(items.parentId, target.id), eq(items.episodeNumber, e.episodeNumber ?? -1)))
            .get();
          if (te) {
            moveUserRefs(ctx, e.id, te.id);
            ctx.db.delete(items).where(eq(items.id, e.id)).run();
            deleted.push(e.id);
          } else {
            ctx.db.update(items).set({ parentId: target.id, showId: into.id }).where(eq(items.id, e.id)).run();
          }
        }
        moveUserRefs(ctx, s.id, target.id);
        ctx.db.delete(items).where(eq(items.id, s.id)).run();
        deleted.push(s.id);
      }
    }
    moveUserRefs(ctx, from.id, into.id);
    ctx.db.delete(items).where(eq(items.id, from.id)).run();
    deleted.push(from.id);
  })();
  return deleted;
}

// ── Apply ────────────────────────────────────────────────────────────────

interface ApplyResult {
  itemIds: number[];
  personIds: number[];
  imageIds: number[];
  detailIds: number[];
}

function matchStateFor(item: Item, opts: MatchOptions): Item['matchState'] {
  if (opts.mode === 'manual') return opts.lock ? 'locked' : 'matched';
  return item.matchState === 'locked' ? 'locked' : 'matched';
}

function applyMovie(ctx: Ctx, item: Item, m: TmdbMovie, confidence: number, opts: MatchOptions): ApplyResult {
  const settings = ctx.settings.get();
  const lang = settings.metadataLanguage;
  const art = applyArtwork(ctx, item, {
    poster: m.poster_path ? { file_path: m.poster_path } : pickImage(m.images?.posters, lang),
    backdrop: m.backdrop_path ? { file_path: m.backdrop_path } : pickImage(m.images?.backdrops, lang),
    logo: pickImage(m.images?.logos, lang),
  });
  const title = m.title || item.title;
  const patch = respectEdits(item, {
    title,
    sortTitle: sortTitleOf(title),
    originalTitle: m.original_title ?? null,
    year: yearOf(m.release_date) ?? item.year,
    overview: m.overview || null,
    tagline: m.tagline || null,
    releaseDate: m.release_date || null,
    runtimeMin: m.runtime || null,
    rating: m.vote_average ? Math.round(m.vote_average * 10) / 10 : null,
    certification: certificationFromMovie(m, settings.metadataRegion),
    genres: (m.genres ?? []).map((g) => g.name),
    studios: (m.production_companies ?? []).map((c) => c.name).slice(0, 5),
  });
  ctx.db
    .update(items)
    .set({
      ...patch,
      ...art.patch,
      tmdbId: m.id,
      imdbId: m.imdb_id || m.external_ids?.imdb_id || item.imdbId,
      collectionId: m.belongs_to_collection?.id ?? 0,
      collectionName: m.belongs_to_collection?.name ?? null,
      matchState: matchStateFor(item, opts),
      matchConfidence: confidence,
      metadataUpdatedAt: iso(),
      updatedAt: iso(),
    })
    .where(eq(items.id, item.id))
    .run();
  const ppl = applyCredits(ctx, item.id, m.credits);
  return { itemIds: [item.id], personIds: ppl.personIds, imageIds: [...art.imageIds, ...ppl.imageIds], detailIds: ppl.detailIds };
}

async function applyShow(ctx: Ctx, show: Item, t: TmdbTv, confidence: number, opts: MatchOptions & { showFields: boolean }): Promise<ApplyResult> {
  const settings = ctx.settings.get();
  const lang = settings.metadataLanguage;
  const tmdb = getTmdb(ctx);
  const result: ApplyResult = { itemIds: [show.id], personIds: [], imageIds: [], detailIds: [] };

  if (opts.showFields) {
    const art = applyArtwork(ctx, show, {
      poster: t.poster_path ? { file_path: t.poster_path } : pickImage(t.images?.posters, lang),
      backdrop: t.backdrop_path ? { file_path: t.backdrop_path } : pickImage(t.images?.backdrops, lang),
      logo: pickImage(t.images?.logos, lang),
    });
    const title = t.name || show.title;
    const studios = [...new Set([...(t.networks ?? []).map((n) => n.name), ...(t.production_companies ?? []).map((c) => c.name)])].slice(0, 6);
    const patch = respectEdits(show, {
      title,
      sortTitle: sortTitleOf(title),
      originalTitle: t.original_name ?? null,
      year: yearOf(t.first_air_date) ?? show.year,
      overview: t.overview || null,
      tagline: t.tagline || null,
      releaseDate: t.first_air_date || null,
      runtimeMin: t.episode_run_time?.[0] ?? null,
      rating: t.vote_average ? Math.round(t.vote_average * 10) / 10 : null,
      certification: certificationFromTv(t, settings.metadataRegion),
      genres: (t.genres ?? []).map((g) => g.name),
      studios,
    });
    ctx.db
      .update(items)
      .set({
        ...patch,
        ...art.patch,
        tmdbId: t.id,
        imdbId: t.external_ids?.imdb_id || show.imdbId,
        animeAuto: animeByTmdb(t),
        matchState: matchStateFor(show, opts),
        matchConfidence: confidence,
        metadataUpdatedAt: iso(),
        updatedAt: iso(),
      })
      .where(eq(items.id, show.id))
      .run();
    const creators = (t as TmdbTv & { created_by?: { id: number; name: string; profile_path?: string | null }[] }).created_by ?? [];
    const ppl = applyCredits(ctx, show.id, t.credits, creators);
    result.personIds.push(...ppl.personIds);
    result.imageIds.push(...art.imageIds, ...ppl.imageIds);
    result.detailIds.push(...ppl.detailIds);
  }

  // A refresh or Fix match places renumbered episodes again, from their files' own numbers: an
  // older placement may have used an out-of-date ID list.
  if (opts.mode && opts.mode !== 'auto') {
    const back = restoreFileNumbers(ctx, show);
    if (back.length) result.itemIds.push(...back);
  }

  // Seasons TMDB doesn't have, anime or not: one of its "Seasons" episode groups says where they
  // are. TMDB's own split comes before the anime ID list, which can lag behind TMDB merging seasons.
  if (unplaced(episodeNumbers(ctx, show.id), t.seasons ?? []).length) {
    const moves = await groupMoves(ctx, show, t, opts.signal);
    if (moves.length) {
      ctx.log.info({ showId: show.id, moved: moves.length }, 'episodes placed by TMDB episode group');
      result.itemIds.push(...applyEpisodeMoves(ctx, show, moves));
    }
  }

  // Anime numbered differently from TMDB ("Show - 112", a "season" TMDB keeps as one): renumber first.
  const anime = show.anime ?? (opts.showFields ? animeByTmdb(t) : show.animeAuto);
  if (anime && settings.animeMetadata) {
    const eps = episodeNumbers(ctx, show.id);
    let moves = planRenumber(eps, t.seasons ?? [], []);
    const regular = (t.seasons ?? []).filter((s) => s.season_number >= 1);
    if (regular.length === 1 && eps.some((e) => !e.fixed && e.season > 1)) {
      // Only then is the ID list needed: which "season" of releases starts where in TMDB's one season.
      moves = planRenumber(eps, t.seasons ?? [], (await animeIds(ctx, opts.signal)).filter((e) => e.tmdbTv === t.id));
    }
    if (moves.length) {
      ctx.log.info({ showId: show.id, moved: moves.length }, 'anime episodes renumbered to TMDB');
      result.itemIds.push(...applyEpisodeMoves(ctx, show, moves));
    }
  }

  // Seasons & episodes we actually have on disk.
  const seasons = ctx.db.select().from(items).where(and(eq(items.showId, show.id), eq(items.kind, 'season'))).all();
  const known = new Set((t.seasons ?? []).map((s) => s.season_number));
  for (const season of seasons) {
    const n = season.seasonNumber ?? 0;
    const eps = ctx.db.select().from(items).where(and(eq(items.parentId, season.id), eq(items.kind, 'episode'))).all();
    // Auto mode on an already-matched show: only fetch seasons with new or still unmatched episodes
    // (an episode TMDB lacked last time, or one an older version failed to place, gets another look).
    const settled = (s: Item['matchState']) => s === 'matched' || s === 'locked';
    if (!opts.showFields && opts.mode === 'auto' && season.matchState !== 'pending' && eps.every((e) => settled(e.matchState))) continue;
    let s: TmdbSeason | null = null;
    if (known.size === 0 || known.has(n)) {
      try {
        s = await tmdb.season(t.id, n, opts.signal);
      } catch (err) {
        if (!(err instanceof TmdbError && err.status === 404)) throw err;
      }
    }
    if (!s) {
      ctx.db.update(items).set({ matchState: 'unmatched', updatedAt: iso() }).where(and(eq(items.parentId, season.id), sql`${items.matchState} != 'locked'`)).run();
      ctx.db.update(items).set({ matchState: 'unmatched', updatedAt: iso() }).where(and(eq(items.id, season.id), sql`${items.matchState} != 'locked'`)).run();
      result.itemIds.push(season.id, ...eps.map((e) => e.id));
      continue;
    }
    const sArt = applyArtwork(ctx, season, { poster: s.poster_path ? { file_path: s.poster_path } : null });
    result.imageIds.push(...sArt.imageIds);
    const seasonTitle = s.name || (n === 0 ? 'Specials' : `Season ${n}`);
    ctx.db
      .update(items)
      .set({
        ...respectEdits(season, {
          title: seasonTitle,
          sortTitle: seasonTitle,
          overview: s.overview || null,
          releaseDate: s.air_date || null,
          year: yearOf(s.air_date),
        }),
        ...sArt.patch,
        tmdbId: s.id,
        matchState: season.matchState === 'locked' ? 'locked' : 'matched',
        matchConfidence: confidence,
        metadataUpdatedAt: iso(),
        updatedAt: iso(),
      })
      .where(eq(items.id, season.id))
      .run();
    result.itemIds.push(season.id);
    const byNum = new Map((s.episodes ?? []).map((e) => [e.episode_number, e]));
    // Numbered differently from TMDB (a special slotted in, a double episode split): a file
    // named with the episode's title still finds it. Only for real titles, not "Episode 7".
    const titleKey = (t: string | null | undefined) => (t ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    const byTitle = new Map<string, TmdbEpisode>();
    for (const e of s.episodes ?? []) {
      const k = titleKey(e.name);
      if (k.length >= 4 && !/^episode\d+$/.test(k)) byTitle.set(k, e);
    }
    for (const ep of eps) {
      const k = titleKey(ep.title);
      const first = byNum.get(ep.episodeNumber ?? -1) ?? (k.length >= 4 ? byTitle.get(k) : undefined);
      if (!first) {
        if (ep.matchState !== 'locked') ctx.db.update(items).set({ matchState: 'unmatched', updatedAt: iso() }).where(eq(items.id, ep.id)).run();
        result.itemIds.push(ep.id);
        continue;
      }
      // Multi-episode file: one range item ("E03–E04") carries the combined title.
      const range = ep.episodeEnd && ep.episodeEnd > (ep.episodeNumber ?? 0)
        ? Array.from({ length: ep.episodeEnd - ep.episodeNumber! + 1 }, (_, i) => byNum.get(ep.episodeNumber! + i)).filter((x) => !!x)
        : [first];
      const names = [...new Set(range.map((r) => r.name).filter(Boolean))];
      const title = names.join(' / ') || ep.title;
      const runtime = range.reduce((sum, r) => sum + (r.runtime ?? 0), 0) || null;
      const art = applyArtwork(ctx, ep, { still: first.still_path ? { file_path: first.still_path } : null });
      result.imageIds.push(...art.imageIds);
      ctx.db
        .update(items)
        .set({
          ...respectEdits(ep, {
            title,
            sortTitle: title,
            overview: range.map((r) => r.overview).filter(Boolean).join('\n\n') || null,
            releaseDate: first.air_date || null,
            year: yearOf(first.air_date),
            runtimeMin: runtime,
            rating: first.vote_average ? Math.round(first.vote_average * 10) / 10 : null,
          }),
          ...art.patch,
          tmdbId: first.id,
          matchState: ep.matchState === 'locked' ? 'locked' : 'matched',
          matchConfidence: confidence,
          metadataUpdatedAt: iso(),
          updatedAt: iso(),
        })
        .where(eq(items.id, ep.id))
        .run();
      result.itemIds.push(ep.id);
    }
  }
  return result;
}

// ── Identify ─────────────────────────────────────────────────────────────

interface Identified {
  tmdbId: number;
  confidence: number;
  movie?: TmdbMovie;
  tv?: TmdbTv;
  /** Found on AniList by a cour's own name: where its episodes sit in the TMDB show. */
  anime?: AnimeMatch;
}

async function identify(ctx: Ctx, item: Item, signal?: AbortSignal): Promise<Identified | null> {
  const tmdb = getTmdb(ctx);
  const hints = hintsOf(item);
  const isMovie = item.kind === 'movie';
  if (hints.tmdbId) {
    try {
      if (isMovie) return { tmdbId: hints.tmdbId, confidence: 1, movie: await tmdb.movie(hints.tmdbId, signal) };
      return { tmdbId: hints.tmdbId, confidence: 1, tv: await tmdb.tv(hints.tmdbId, signal) };
    } catch (err) {
      if (!(err instanceof TmdbError && err.status === 404)) throw err;
      ctx.log.warn({ itemId: item.id, tmdbId: hints.tmdbId }, 'tmdb id hint not found, falling back to search');
    }
  }
  if (hints.imdbId) {
    const found = await tmdb.find(hints.imdbId, signal);
    const hit = isMovie ? found.movie_results[0] : found.tv_results[0];
    if (hit) return { tmdbId: hit.id, confidence: 1 };
  }
  const title = hints.title ?? item.title;
  const year = hints.year ?? item.year;
  const kind = isMovie ? 'movie' : 'show';
  let best: MatchCandidate | undefined;
  const consider = (list: MatchCandidate[]) => {
    if (list[0] && (!best || list[0].score > best.score)) best = list[0];
  };
  consider(await searchCandidates(ctx, kind, title, year, signal));
  if ((best?.score ?? 0) < LOW_CONFIDENCE) {
    // TMDB's year can be one off the folder's (a "(1991)" folder can be 1990 there),
    // and the year filter then hides the right film.
    if (year) consider(await searchCandidates(ctx, kind, title, year, signal, false));
    // Folder typos ("Profesor Vantage…", "Sentinels Invinity Siege"): the file names are usually right.
    // Only near-identical spellings count: a different file title can name a whole franchise
    // ("Hollow Dead Webisodes" inside "The Hollow Dead - The Oath").
    const seen = new Set([normalizeTitleKey(title)]);
    for (const alt of fileTitles(ctx, item)) {
      if ((best?.score ?? 0) >= LOW_CONFIDENCE) break;
      const key = normalizeTitleKey(alt.title);
      if (!key || seen.has(key) || !isTypoVariant(title, alt.title)) continue;
      seen.add(key);
      consider(await searchCandidates(ctx, kind, alt.title, alt.year ?? year, signal));
    }
  }
  if (!isMovie && (best?.score ?? 0) < LOW_CONFIDENCE && mayBeAnime(ctx, item)) {
    // Romaji and cour names ("Sousou no Frieren", "… Season 3 Part 2") that TMDB doesn't know.
    const titles = [{ title, year: year ?? null }, ...fileTitles(ctx, item).map((f) => ({ title: f.title, year: f.year }))];
    const seen = new Set<string>();
    const unique = titles.filter((x) => {
      const k = normalizeTitleKey(x.title);
      return k && !seen.has(k) && seen.add(k);
    });
    const a = await identifyAnime(ctx, unique, titleSimilarity, signal);
    if (a && a.score >= LOW_CONFIDENCE && a.score > (best?.score ?? 0)) {
      ctx.log.info({ itemId: item.id, anilistId: a.anilistId, tmdbId: a.tmdbId, season: a.season, offset: a.offset }, 'found on AniList');
      return { tmdbId: a.tmdbId, confidence: Math.min(a.score, 0.99), anime: a };
    }
  }
  if (!best) return null;
  return { tmdbId: best.tmdbId, confidence: best.score };
}

/** Worth looking up on AniList: marked anime, or named the way anime releases are. */
function mayBeAnime(ctx: Ctx, item: Item): boolean {
  if (item.anime !== null) return item.anime;
  if (item.animeAuto || (item.hints as ItemHints | null)?.animeStyle) return true;
  // Shows scanned before opex knew anime names: go by a few of the file names.
  const rows = ctx.db.$client
    .prepare('SELECT f.path FROM media_files f JOIN items e ON e.id = f.item_id WHERE e.show_id = ? LIMIT 5')
    .all(item.id) as { path: string }[];
  return rows.some((r) => looksLikeAnimeRelease(path.basename(r.path, path.extname(r.path))));
}

/** A show's episodes, for renumbering. Locked and already renumbered ones stay put. */
/**
 * Episodes opex renumbered itself (anime, episode groups) put back at their file's own numbers,
 * to be placed again. Absolute numbers ("Show - 112") stay: placing them again gives the same answer.
 */
function restoreFileNumbers(ctx: Ctx, show: Item): number[] {
  const lib = ctx.db.select().from(libraries).where(eq(libraries.id, show.libraryId)).get();
  if (!lib) return [];
  const moves: EpisodeMove[] = [];
  const eps = ctx.db.select().from(items).where(and(eq(items.showId, show.id), eq(items.kind, 'episode'))).all();
  for (const ep of eps) {
    if (!(ep.hints as ItemHints | null)?.animeMapped || ep.matchState === 'locked') continue;
    const file = ctx.db.select({ path: mediaFiles.path }).from(mediaFiles).where(eq(mediaFiles.itemId, ep.id)).orderBy(mediaFiles.id).get();
    const root = file && lib.paths.find((r) => isWithin(r, file.path));
    if (!file || !root) continue;
    const p = parseMediaPath(relPath(root, file.path), 'shows');
    if (p.kind !== 'episode' || p.absolute) continue;
    moves.push({ id: ep.id, season: p.season, episode: p.episode, episodeEnd: p.episodeEnd });
  }
  return moves.length ? applyEpisodeMoves(ctx, show, moves, false) : [];
}

/** The "Seasons" episode group (type 6) that places the most of a show's unplaced episodes. */
async function groupMoves(ctx: Ctx, show: Item, t: TmdbTv, signal?: AbortSignal): Promise<EpisodeMove[]> {
  const tmdb = getTmdb(ctx);
  let best: EpisodeMove[] = [];
  try {
    const groups = ((await tmdb.episodeGroups(t.id, signal)).results ?? [])
      .filter((g) => g.type === 6)
      .sort((a, b) => b.episode_count - a.episode_count)
      .slice(0, 3);
    const eps = episodeNumbers(ctx, show.id);
    for (const g of groups) {
      const moves = planFromEpisodeGroup(eps, t.seasons ?? [], await tmdb.episodeGroup(g.id, signal));
      if (moves.length > best.length) best = moves;
    }
  } catch (err) {
    if (err instanceof TmdbError && err.status === 499) throw err;
    ctx.log.warn({ showId: show.id, err: String(err) }, 'tmdb episode groups unavailable');
  }
  return best;
}

function episodeNumbers(ctx: Ctx, showId: number): EpisodeNumbers[] {
  return ctx.db
    .select()
    .from(items)
    .where(and(eq(items.showId, showId), eq(items.kind, 'episode')))
    .all()
    .filter((e) => e.seasonNumber !== null && e.episodeNumber !== null)
    .map((e) => {
      const h = (e.hints ?? {}) as ItemHints;
      return {
        id: e.id,
        season: e.seasonNumber!,
        episode: e.episodeNumber!,
        episodeEnd: e.episodeEnd,
        absolute: !!h.absolute,
        fixed: e.matchState === 'locked' || !!h.animeMapped,
      };
    });
}

/**
 * Move episodes to new numbers (creating seasons as needed). One landing on an episode that's
 * already there joins it, files and watch state included. Returns the ids changed or removed.
 */
function applyEpisodeMoves(ctx: Ctx, show: Item, moves: EpisodeMove[], mapped = true): number[] {
  const touched: number[] = [];
  ctx.db.$client.transaction(() => {
    for (const m of moves) {
      const ep = getItem(ctx, m.id);
      if (!ep) continue;
      let season = ctx.db
        .select()
        .from(items)
        .where(and(eq(items.showId, show.id), eq(items.kind, 'season'), eq(items.seasonNumber, m.season)))
        .get();
      if (!season) {
        const title = m.season === 0 ? 'Specials' : `Season ${m.season}`;
        season = ctx.db
          .insert(items)
          .values({ libraryId: show.libraryId, kind: 'season', parentId: show.id, showId: show.id, seasonNumber: m.season, title, sortTitle: title, folderKey: `${show.folderKey}:s${m.season}`, matchState: 'pending' })
          .returning()
          .get();
      } else if (season.matchState !== 'locked') {
        ctx.db.update(items).set({ matchState: 'pending' }).where(eq(items.id, season.id)).run();
      }
      touched.push(season.id);
      const there = ctx.db
        .select()
        .from(items)
        .where(and(eq(items.parentId, season.id), eq(items.kind, 'episode'), eq(items.episodeNumber, m.episode), sql`${items.id} != ${ep.id}`))
        .get();
      if (there) {
        touched.push(...mergeItems(ctx, ep.id, there.id), there.id);
        continue;
      }
      const hints: ItemHints = { ...((ep.hints ?? {}) as ItemHints), animeMapped: true };
      if (!mapped) delete hints.animeMapped;
      ctx.db
        .update(items)
        .set({
          parentId: season.id,
          seasonNumber: m.season,
          episodeNumber: m.episode,
          episodeEnd: m.episodeEnd,
          folderKey: `${show.folderKey}:s${m.season}e${m.episode}`,
          hints,
          matchState: 'pending',
          updatedAt: iso(),
        })
        .where(eq(items.id, ep.id))
        .run();
      touched.push(ep.id);
    }
    // Seasons left with nothing in them.
    const empty = ctx.db.$client
      .prepare(
        `SELECT s.id FROM items s WHERE s.show_id = ? AND s.kind = 'season' AND s.match_state != 'locked'
           AND NOT EXISTS (SELECT 1 FROM items e WHERE e.parent_id = s.id)`,
      )
      .all(show.id) as { id: number }[];
    for (const r of empty) {
      ctx.db.delete(items).where(eq(items.id, r.id)).run();
      touched.push(r.id);
    }
  })();
  return [...new Set(touched)];
}

/** Same title give or take a typo: similar length and spelling. */
export function isTypoVariant(a: string, b: string): boolean {
  const x = normalizeTitleKey(a);
  const y = normalizeTitleKey(b);
  if (!x || !y) return false;
  return Math.min(x.length, y.length) / Math.max(x.length, y.length) >= 0.85 && titleSimilarity(x, y) >= 0.75;
}

/** Titles parsed from an item's file names (shows: the part before the episode marker). */
export function fileTitles(ctx: Ctx, item: Item, limit = 3): NameParse[] {
  const rows =
    item.kind === 'movie'
      ? ctx.db.select({ path: mediaFiles.path }).from(mediaFiles).where(eq(mediaFiles.itemId, item.id)).limit(5).all()
      : (ctx.db.$client
          .prepare('SELECT f.path FROM media_files f JOIN items e ON e.id = f.item_id WHERE e.show_id = ? ORDER BY e.season_number, e.episode_number LIMIT 5')
          .all(item.id) as { path: string }[]);
  const out: NameParse[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const base = path.basename(r.path);
    const stem = base.slice(0, base.length - path.extname(base).length);
    let p: NameParse;
    if (item.kind === 'movie') {
      p = parseName(stem);
    } else {
      const ep = matchEpisode(stem, null);
      const before = ep ? stem.slice(0, ep.start).replace(/[\s._-]+$/, '') : '';
      if (!before) continue;
      p = parseName(before);
    }
    const key = normalizeTitleKey(p.title);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(p);
    if (out.length >= limit) break;
  }
  return out;
}

// ── Entry point ──────────────────────────────────────────────────────────

/** Match (or refresh) an item. Seasons/episodes delegate to their show. */
export async function matchItem(ctx: Ctx, itemId: number, opts: MatchOptions = {}): Promise<{ itemId: number; state: Item['matchState'] } | null> {
  const mode = opts.mode ?? 'auto';
  const original = getItem(ctx, itemId);
  if (!original) return null;
  let item = rootItemOf(ctx, original);
  if (item.kind !== 'movie' && item.kind !== 'show') return null;
  const tmdb = getTmdb(ctx);
  if (!tmdb.hasKey()) {
    ctx.log.debug({ itemId }, 'no TMDB key; skipping match');
    return { itemId: item.id, state: item.matchState };
  }

  let ident: Identified | null;
  let showFields = true;
  if (mode === 'manual' && opts.tmdbId) {
    ident = { tmdbId: opts.tmdbId, confidence: 1 };
  } else if (mode === 'reidentify' && item.matchState !== 'locked') {
    ident = await identify(ctx, item, opts.signal);
    if (item.tmdbId && item.matchState === 'matched') {
      // Keep the current match unless the new search is clearly better.
      if (ident && ident.tmdbId === item.tmdbId && ident.confidence > (item.matchConfidence ?? 0)) {
        // Same title, now found with more certainty (e.g. via the file name): stop flagging it.
        ctx.db.update(items).set({ matchConfidence: ident.confidence, updatedAt: iso() }).where(eq(items.id, item.id)).run();
        return { itemId: item.id, state: item.matchState };
      }
      if (!ident || ident.tmdbId === item.tmdbId || ident.confidence <= (item.matchConfidence ?? 0)) return { itemId: item.id, state: item.matchState };
    }
  } else if (item.tmdbId && (item.matchState === 'locked' || item.matchState === 'matched')) {
    // Already identified: refresh, or (auto) only fill in new episodes.
    if (mode === 'auto' && item.kind === 'movie') return { itemId: item.id, state: item.matchState };
    ident = { tmdbId: item.tmdbId, confidence: item.matchConfidence ?? 1 };
    showFields = mode !== 'auto' || item.metadataUpdatedAt === null;
  } else if (item.matchState === 'locked') {
    return { itemId: item.id, state: item.matchState };
  } else {
    ident = await identify(ctx, item, opts.signal);
  }

  if (!ident || ident.confidence < MATCH_THRESHOLD) {
    ctx.db
      .update(items)
      .set({ matchState: 'unmatched', matchConfidence: ident?.confidence ?? 0, updatedAt: iso() })
      .where(eq(items.id, item.id))
      .run();
    if (item.kind === 'show') {
      ctx.db
        .update(items)
        .set({ matchState: 'unmatched', updatedAt: iso() })
        .where(and(eq(items.showId, item.id), or(eq(items.matchState, 'pending'), isNull(items.tmdbId))))
        .run();
    }
    // Not on TMDB: use the folder's .nfo files and artwork instead.
    let local: number[] = [];
    if (!item.tmdbId) {
      try {
        local = await applyLocalMetadata(ctx, item.id);
      } catch (err) {
        ctx.log.warn({ err: (err as Error).message, itemId: item.id }, 'local metadata failed');
      }
    }
    reindexItems(ctx, [...new Set([item.id, ...local])]);
    ctx.events.broadcast({ type: 'item-changed', itemId: item.id });
    return { itemId: item.id, state: 'unmatched' };
  }

  // Found by a cour's own name: put its episodes where that cour sits in the TMDB show first,
  // so they don't collide with the first cour's when it joins the show below.
  if (ident.anime && item.kind === 'show') {
    const moves = planCour(episodeNumbers(ctx, item.id), ident.anime);
    if (moves.length) reindexItems(ctx, applyEpisodeMoves(ctx, item, moves));
  }

  // Another item in this library already has this TMDB id: merge into it (keeps history).
  const dup = ctx.db
    .select()
    .from(items)
    .where(and(eq(items.libraryId, item.libraryId), eq(items.kind, item.kind), eq(items.tmdbId, ident.tmdbId), sql`${items.id} != ${item.id}`))
    .orderBy(items.id)
    .get();
  if (dup) {
    ctx.log.info({ from: item.id, into: dup.id, tmdbId: ident.tmdbId }, 'merging duplicate item');
    const deleted = mergeItems(ctx, item.id, dup.id);
    reindexItems(ctx, deleted);
    item = getItem(ctx, dup.id)!;
    showFields = true;
  }

  let res: ApplyResult;
  if (item.kind === 'movie') {
    const m = ident.movie ?? (await tmdb.movie(ident.tmdbId, opts.signal));
    res = applyMovie(ctx, item, m, ident.confidence, opts);
  } else {
    const t = ident.tv ?? (await tmdb.tv(ident.tmdbId, opts.signal));
    res = await applyShow(ctx, item, t, ident.confidence, { ...opts, mode, showFields });
  }
  const itemIdsAll = [...new Set(res.itemIds)];
  reindexItems(ctx, itemIdsAll);
  if (res.personIds.length) reindexPeople(ctx, [...new Set(res.personIds)]);
  enqueueArtwork(ctx, res.imageIds, `item:${item.id}`);
  if (res.detailIds.length) {
    ctx.jobs.enqueue('match', { personIds: [...new Set(res.detailIds)] }, { dedupeKey: `people:${item.id}`, priority: -5 });
  }
  ctx.events.broadcast({ type: 'item-changed', itemId: item.id });
  ctx.events.broadcast({ type: 'library-changed', libraryId: item.libraryId });
  // It may be on someone's watchlist from before it was in the library (e.g. just downloaded).
  adoptWantedTitles(ctx, { itemIds: [item.id] });
  const final = getItem(ctx, item.id)!;
  return { itemId: final.id, state: final.matchState };
}

/** Fetch biographies for people that don't have them yet. */
export async function fetchPeopleDetails(ctx: Ctx, personIds: number[], signal?: AbortSignal): Promise<void> {
  if (!personIds.length) return;
  const tmdb = getTmdb(ctx);
  const rows = ctx.db.select().from(people).where(and(inArray(people.id, personIds), isNull(people.detailsFetchedAt))).all();
  const changed: number[] = [];
  for (const p of rows) {
    if (!p.tmdbId) continue;
    try {
      const d = await tmdb.person(p.tmdbId, signal);
      ctx.db
        .update(people)
        .set({
          biography: d.biography || null,
          birthday: d.birthday || null,
          placeOfBirth: d.place_of_birth || null,
          knownFor: d.known_for_department ?? p.knownFor,
          detailsFetchedAt: iso(),
        })
        .where(eq(people.id, p.id))
        .run();
      changed.push(p.id);
    } catch (err) {
      if (err instanceof TmdbError && err.status === 404) {
        ctx.db.update(people).set({ detailsFetchedAt: iso() }).where(eq(people.id, p.id)).run();
        continue;
      }
      throw err;
    }
  }
  if (changed.length) reindexPeople(ctx, changed);
}

/** TMDB images for the artwork picker. */
export async function artworkOptions(ctx: Ctx, item: Item, signal?: AbortSignal): Promise<TmdbImages> {
  const tmdb = getTmdb(ctx);
  const root = rootItemOf(ctx, item);
  if (!root.tmdbId) return {};
  if (item.kind === 'movie') return tmdb.movieImages(root.tmdbId, signal);
  if (item.kind === 'show') return tmdb.tvImages(root.tmdbId, signal);
  if (item.kind === 'season') return tmdb.seasonImages(root.tmdbId, item.seasonNumber ?? 0, signal);
  return tmdb.episodeImages(root.tmdbId, item.seasonNumber ?? 0, item.episodeNumber ?? 0, signal);
}
