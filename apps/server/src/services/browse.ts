/**
 * Home rows, library browsing (filters/sort/pagination/facets/letters) and person
 * pages. Library-sized work is done with a handful of aggregate queries and then
 * filtered/sorted in memory (a home library is thousands of titles, not millions).
 */
import type {
  HomeResponse,
  HomeRow,
  ItemSummary,
  LibraryItemsQuery,
  LibraryItemsResponse,
  PersonDetail,
} from '@opex/shared';
import { HttpError } from '../auth/auth';
import type { Ctx } from '../context';
import { loadItemSummaries, summariesInOrder } from '../dto/items';
import {
  IN_IDS,
  allowedLibraryIds,
  canAccessItem,
  canAccessLibrary,
  dayKey,
  filterVisible,
  idsJson,
  isInProgress,
  loadImages,
  librarySql,
  loadShowCounts,
  row,
  rows,
  stableHash,
} from '../dto/queries';
import { listPlaylists } from './playlists';
import { getContinueWatching } from './watch';
import { getWatchlist } from './watchlist';

type BrowseCtx = Pick<Ctx, 'db' | 'settings' | 'events' | 'config'>;

const ROW_LIMIT = 20;
const HERO_COUNT = 5;
const GEM_MIN_RATING = 7;

// ── Top-level facts ──────────────────────────────────────────────────────

export interface TopFacts {
  id: number;
  kind: 'movie' | 'show';
  libraryId: number;
  title: string;
  sortTitle: string;
  year: number | null;
  addedAt: string;
  rating: number | null;
  runtimeMin: number | null;
  genres: string[];
  backdropId: number | null;
  /** Has a playable file (movie) / episode (show). */
  available: boolean;
  width: number | null;
  height: number | null;
  hdr: boolean;
  maxChannels: number | null;
  hasState: boolean;
  lastWatched: string | null;
  watched: boolean;
  started: boolean;
  inProgress: boolean;
}

const parseGenres = (raw: string | null): string[] => {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter((g): g is string => typeof g === 'string') : [];
  } catch {
    return [];
  }
};

/** Movies and shows (optionally of one library) visible to the user, with browse facts. */
export function loadTopFacts(ctx: Pick<Ctx, 'db' | 'settings'>, userId: number, libraryId?: number): TopFacts[] {
  // One library (when asked for) and always only the user's libraries.
  const allowed = librarySql('i', allowedLibraryIds(ctx, userId));
  const libFilter = (libraryId !== undefined ? 'AND i.library_id = ?' : '') + allowed.sql;
  const libArgs = [...(libraryId !== undefined ? [libraryId] : []), ...allowed.args];
  const base = rows<{
    id: number;
    kind: 'movie' | 'show';
    libraryId: number;
    title: string;
    sortTitle: string;
    year: number | null;
    addedAt: string;
    rating: number | null;
    runtimeMin: number | null;
    genres: string | null;
    backdropId: number | null;
  }>(
    ctx,
    `SELECT i.id, i.kind, i.library_id AS libraryId, i.title, i.sort_title AS sortTitle, i.year, i.added_at AS addedAt,
            i.rating, i.runtime_min AS runtimeMin, i.genres, i.backdrop_id AS backdropId
       FROM items i WHERE i.kind IN ('movie', 'show') ${libFilter}`,
    ...libArgs,
  );
  const media = new Map(
    rows<{ topId: number; w: number | null; h: number | null; hdr: number; ch: number | null }>(
      ctx,
      `SELECT CASE WHEN i.kind = 'episode' THEN i.show_id ELSE i.id END AS topId,
              MAX(v.width) AS w, MAX(v.height) AS h,
              MAX(CASE WHEN v.hdr IS NOT NULL AND v.hdr <> 'sdr' THEN 1 ELSE 0 END) AS hdr,
              MAX(a.channels) AS ch
         FROM items i
         JOIN media_files f ON f.item_id = i.id AND f.missing_since IS NULL
         LEFT JOIN media_streams v ON v.file_id = f.id AND v.type = 'video'
         LEFT JOIN media_streams a ON a.file_id = f.id AND a.type = 'audio'
        WHERE i.kind IN ('movie', 'episode') ${libFilter}
        GROUP BY topId`,
      ...libArgs,
    ).map((r) => [r.topId, r]),
  );
  const activity = new Map(
    rows<{ topId: number; lastAct: string }>(
      ctx,
      `SELECT CASE WHEN i.kind IN ('episode', 'season') THEN COALESCE(i.show_id, i.parent_id) ELSE i.id END AS topId,
              MAX(MAX(COALESCE(s.last_played_at, ''), COALESCE(s.watched_at, ''))) AS lastAct
         FROM user_item_state s JOIN items i ON i.id = s.item_id
        WHERE s.user_id = ? ${libFilter}
        GROUP BY topId`,
      userId,
      ...libArgs,
    ).map((r) => [r.topId, r.lastAct]),
  );
  const movieStates = new Map(
    rows<{ itemId: number; positionS: number; durationS: number; watched: number }>(
      ctx,
      `SELECT s.item_id AS itemId, s.position_s AS positionS, s.duration_s AS durationS, s.watched
         FROM user_item_state s JOIN items i ON i.id = s.item_id
        WHERE s.user_id = ? AND i.kind = 'movie' ${libFilter}`,
      userId,
      ...libArgs,
    ).map((r) => [r.itemId, r]),
  );
  const counts = loadShowCounts(
    ctx,
    userId,
    base.filter((b) => b.kind === 'show').map((b) => b.id),
  );
  const threshold = ctx.settings.get().markWatchedPercent;

  const out: TopFacts[] = [];
  for (const b of base) {
    const m = media.get(b.id);
    const hasState = activity.has(b.id);
    if (!m && !hasState) continue;
    let watched = false;
    let started = false;
    let inProgress = false;
    if (b.kind === 'movie') {
      const s = movieStates.get(b.id);
      watched = s?.watched === 1;
      inProgress = isInProgress(s, threshold);
      started = watched || (s?.positionS ?? 0) > 0;
    } else {
      const c = counts.get(b.id);
      watched = !!c && c.total > 0 && c.watched >= c.total;
      started = !!c && (c.watched > 0 || c.inProgress > 0);
      inProgress = started && !watched;
    }
    out.push({
      id: b.id,
      kind: b.kind,
      libraryId: b.libraryId,
      title: b.title,
      sortTitle: b.sortTitle,
      year: b.year,
      addedAt: b.addedAt,
      rating: b.rating,
      runtimeMin: b.runtimeMin,
      genres: parseGenres(b.genres),
      backdropId: b.backdropId,
      available: !!m,
      width: m?.w ?? null,
      height: m?.h ?? null,
      hdr: m?.hdr === 1,
      maxChannels: m?.ch ?? null,
      hasState,
      lastWatched: activity.get(b.id) || null,
      watched,
      started,
      inProgress,
    });
  }
  return out;
}

// ── Library browse ───────────────────────────────────────────────────────

const encodeCursor = (offset: number) => Buffer.from(`o:${offset}`).toString('base64url');
function decodeCursor(cursor: string): number {
  const m = /^o:(\d{1,9})$/.exec(Buffer.from(cursor, 'base64url').toString());
  if (!m) throw new HttpError(400, 'bad_cursor', 'Invalid cursor');
  return Number(m[1]);
}

function resolutionBucket(w: number | null, h: number | null): '4K' | '1080p' | '720p' | 'SD' | null {
  const ww = w ?? 0;
  const hh = h ?? 0;
  if (!ww && !hh) return null;
  if (ww >= 3200 || hh >= 1800) return '4K';
  if (ww >= 1800 || hh >= 1000) return '1080p';
  if (ww >= 1200 || hh >= 700) return '720p';
  return 'SD';
}

/** A–Z, or '#' for anything else (digits, symbols). Diacritics are folded. */
export function letterOf(sortTitle: string): string {
  const c = sortTitle.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().charAt(0).toUpperCase();
  return c >= 'A' && c <= 'Z' ? c : '#';
}

const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

export function listLibraryItems(ctx: BrowseCtx, userId: number, libraryId: number, q: LibraryItemsQuery): LibraryItemsResponse {
  const lib = row<{ id: number }>(ctx, `SELECT id FROM libraries WHERE id = ?`, libraryId);
  if (!lib || !canAccessLibrary(ctx, userId, libraryId)) throw new HttpError(404, 'not_found', 'Library not found');
  const facts = loadTopFacts(ctx, userId, libraryId);

  const genres = [...new Set(facts.flatMap((f) => f.genres))].sort((a, b) => collator.compare(a, b));
  const decades = [...new Set(facts.filter((f) => f.year).map((f) => Math.floor(f.year! / 10) * 10))].sort((a, b) => a - b);

  const filtered = facts.filter((f) => {
    if (q.genre && !f.genres.some((g) => g.toLowerCase() === q.genre!.toLowerCase())) return false;
    if (q.decade !== undefined && (f.year === null || f.year < q.decade || f.year > q.decade + 9)) return false;
    if (q.watched === 'watched' && !f.watched) return false;
    if (q.watched === 'unwatched' && f.watched) return false;
    if (q.watched === 'inprogress' && !f.inProgress) return false;
    if (q.resolution && resolutionBucket(f.width, f.height) !== q.resolution) return false;
    if (q.hdr === 'hdr' && !f.hdr) return false;
    if (q.hdr === 'sdr' && (f.hdr || !f.available)) return false;
    if (q.channels) {
      const ch = f.maxChannels ?? 0;
      if (q.channels === 'stereo' && !(ch > 0 && ch <= 2)) return false;
      if (q.channels === '5.1' && !(ch >= 6 && ch < 8)) return false;
      if (q.channels === '7.1' && ch < 8) return false;
    }
    return true;
  });

  const dir = q.order === 'desc' ? -1 : 1;
  const nullsLast = <T>(a: T | null, b: T | null, cmp: (x: T, y: T) => number): number => {
    if (a === null && b === null) return 0;
    if (a === null) return 1;
    if (b === null) return -1;
    return cmp(a, b) * dir;
  };
  const num = (x: number, y: number) => x - y;
  const str = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  const byTitle = (a: TopFacts, b: TopFacts) => collator.compare(a.sortTitle, b.sortTitle) || a.id - b.id;
  const primary = (a: TopFacts, b: TopFacts): number => {
    switch (q.sort) {
      case 'year':
        return nullsLast(a.year, b.year, num);
      case 'added':
        return nullsLast(a.addedAt, b.addedAt, str);
      case 'rating':
        return nullsLast(a.rating, b.rating, num);
      case 'runtime':
        return nullsLast(a.runtimeMin, b.runtimeMin, num);
      case 'lastWatched':
        return nullsLast(a.lastWatched, b.lastWatched, str);
      default:
        return byTitle(a, b) * dir;
    }
  };
  filtered.sort((a, b) => primary(a, b) || byTitle(a, b));

  const letters: Record<string, number> = {};
  if (q.sort === 'title') {
    filtered.forEach((f, i) => {
      const l = letterOf(f.sortTitle);
      if (letters[l] === undefined) letters[l] = i;
    });
  }

  let offset = 0;
  if (q.cursor) offset = decodeCursor(q.cursor);
  else if (q.letter && q.sort === 'title') {
    // Jump: start the page at the first item of that letter (the list itself is unchanged).
    const l = q.letter === '#' ? '#' : letterOf(q.letter);
    offset = letters[l] ?? 0;
  }
  const page = filtered.slice(offset, offset + q.limit);
  const next = offset + q.limit;
  return {
    items: summariesInOrder(
      ctx,
      userId,
      page.map((f) => f.id),
    ),
    total: filtered.length,
    nextCursor: next < filtered.length ? encodeCursor(next) : null,
    genres,
    decades,
    letters,
  };
}

// ── Home ─────────────────────────────────────────────────────────────────

function recentEpisodes(ctx: BrowseCtx, userId: number): ItemSummary[] {
  const lib = librarySql('e', allowedLibraryIds(ctx, userId));
  const groups = rows<{ showId: number; newestId: number; cnt: number }>(
    ctx,
    `WITH avail AS (
       SELECT e.id, e.show_id, e.added_at, e.season_number, e.episode_number FROM items e
        WHERE e.kind = 'episode' AND e.show_id IS NOT NULL${lib.sql}
          AND EXISTS (SELECT 1 FROM media_files f WHERE f.item_id = e.id AND f.missing_since IS NULL)
     ), recent AS (
       SELECT show_id, MAX(added_at) AS newest FROM avail GROUP BY show_id ORDER BY newest DESC LIMIT ?
     )
     SELECT r.show_id AS showId,
            (SELECT a.id FROM avail a WHERE a.show_id = r.show_id
              ORDER BY a.added_at DESC, a.season_number DESC, a.episode_number DESC, a.id DESC LIMIT 1) AS newestId,
            (SELECT COUNT(*) FROM avail a WHERE a.show_id = r.show_id
              AND a.added_at >= strftime('%Y-%m-%dT%H:%M:%fZ', r.newest, '-14 days')) AS cnt
       FROM recent r ORDER BY r.newest DESC, r.show_id DESC`,
    ...lib.args,
    ROW_LIMIT,
  );
  const m = loadItemSummaries(ctx, userId, groups.map((g) => g.newestId));
  const out: ItemSummary[] = [];
  for (const g of groups) {
    const s = m.get(g.newestId);
    if (s) out.push({ ...s, newEpisodeCount: Math.max(1, g.cnt) });
  }
  return out;
}

interface BecauseRow {
  seed: { id: number; title: string };
  ids: number[];
}

function becauseYouWatched(ctx: BrowseCtx, userId: number, facts: TopFacts[]): BecauseRow | null {
  const seedRow = row<{ topId: number }>(
    ctx,
    `SELECT CASE WHEN i.kind = 'episode' THEN i.show_id ELSE i.id END AS topId
       FROM user_item_state s JOIN items i ON i.id = s.item_id
      WHERE s.user_id = ? AND (s.watched = 1 OR s.position_s > 0) AND i.kind IN ('movie', 'episode')
      ORDER BY MAX(COALESCE(s.last_played_at, ''), COALESCE(s.watched_at, '')) DESC LIMIT 1`,
    userId,
  );
  if (!seedRow?.topId || !canAccessItem(ctx, userId, seedRow.topId)) return null;
  const seed = row<{ id: number; title: string; genres: string | null }>(
    ctx,
    `SELECT id, title, genres FROM items WHERE id = ?`,
    seedRow.topId,
  );
  if (!seed) return null;
  const seedGenres = new Set(parseGenres(seed.genres).map((g) => g.toLowerCase()));
  const seedPeople = rows<{ personId: number }>(
    ctx,
    `SELECT DISTINCT person_id AS personId FROM item_people
      WHERE item_id = ? AND ((kind = 'cast' AND ord < 15) OR (kind = 'crew' AND job IN ('Director', 'Creator', 'Writer')))`,
    seed.id,
  ).map((r) => r.personId);
  const peopleOverlap = new Map<number, number>();
  if (seedPeople.length) {
    for (const r of rows<{ itemId: number; n: number }>(
      ctx,
      `SELECT item_id AS itemId, COUNT(DISTINCT person_id) AS n FROM item_people
        WHERE person_id IN ${IN_IDS} AND item_id <> ? GROUP BY item_id`,
      idsJson(seedPeople),
      seed.id,
    )) {
      peopleOverlap.set(r.itemId, r.n);
    }
  }
  const scored = facts
    .filter((f) => f.available && f.id !== seed.id && !f.watched)
    .map((f) => ({
      f,
      score: f.genres.filter((g) => seedGenres.has(g.toLowerCase())).length + 2 * (peopleOverlap.get(f.id) ?? 0),
    }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || (b.f.rating ?? 0) - (a.f.rating ?? 0) || a.f.id - b.f.id);
  if (!scored.length) return null;
  return { seed, ids: scored.slice(0, ROW_LIMIT).map((x) => x.f.id) };
}

function dailyShuffle(list: TopFacts[], salt: string): TopFacts[] {
  return [...list]
    .map((f) => ({ f, k: stableHash(`${salt}:${f.id}`) }))
    .sort((a, b) => a.k - b.k || a.f.id - b.f.id)
    .map((x) => x.f);
}

export function getHome(ctx: BrowseCtx, userId: number): HomeResponse {
  const facts = loadTopFacts(ctx, userId);
  const day = dayKey();
  const rowsOut: HomeRow[] = [];

  const recentMovies = facts
    .filter((f) => f.kind === 'movie' && f.available)
    .sort((a, b) => b.addedAt.localeCompare(a.addedAt) || b.id - a.id)
    .slice(0, ROW_LIMIT)
    .map((f) => f.id);
  const because = becauseYouWatched(ctx, userId, facts);
  const gems = dailyShuffle(
    facts.filter((f) => f.available && (f.rating ?? 0) >= GEM_MIN_RATING && !f.started),
    `${day}:${userId}:gems`,
  )
    .slice(0, ROW_LIMIT)
    .map((f) => f.id);
  let heroPool = facts.filter((f) => f.available && f.backdropId !== null && !f.started);
  if (!heroPool.length) heroPool = facts.filter((f) => f.available && f.backdropId !== null && !f.watched);
  const hero = dailyShuffle(heroPool, `${day}:${userId}:hero`)
    .slice(0, HERO_COUNT)
    .map((f) => f.id);

  // One batched summary load for the fact-based rows.
  const summaries = loadItemSummaries(ctx, userId, [...recentMovies, ...(because?.ids ?? []), ...gems, ...hero]);
  const pick = (ids: number[]) => ids.map((id) => summaries.get(id)).filter((x): x is ItemSummary => !!x);

  const push = (r: HomeRow) => {
    if (r.items.length || r.playlists?.length) rowsOut.push(r);
  };
  push({ id: 'continue', kind: 'continue', title: 'Continue Watching', layout: 'landscape', items: getContinueWatching(ctx, userId, ROW_LIMIT) });
  push({ id: 'recent-movies', kind: 'recent-movies', title: 'Recently Added Films', layout: 'poster', items: pick(recentMovies) });
  push({ id: 'recent-episodes', kind: 'recent-episodes', title: 'Recently Added Episodes', layout: 'landscape', items: recentEpisodes(ctx, userId) });
  push({
    id: 'watchlist',
    kind: 'watchlist',
    title: 'Watchlist',
    layout: 'poster',
    items: getWatchlist(ctx, userId)
      .filter((e) => !e.finished)
      .slice(0, ROW_LIMIT)
      .map((e) => e.item),
    href: '/watchlist',
  });
  push({ id: 'playlists', kind: 'playlists', title: 'My Playlists', layout: 'poster', items: [], playlists: listPlaylists(ctx, userId) });
  if (because) {
    push({ id: `because-${because.seed.id}`, kind: 'because', title: `Because you watched ${because.seed.title}`, layout: 'poster', items: pick(because.ids) });
  }
  push({ id: 'gems', kind: 'gems', title: 'Unwatched Gems', layout: 'poster', items: pick(gems) });

  const heroItems = pick(hero);
  if (heroItems.length) {
    const taglines = new Map(
      rows<{ id: number; tagline: string | null }>(ctx, `SELECT id, tagline FROM items WHERE id IN ${IN_IDS}`, idsJson(heroItems.map((i) => i.id))).map((r) => [r.id, r.tagline]),
    );
    for (const it of heroItems) it.tagline = taglines.get(it.id) ?? null;
  }
  return { hero: heroItems, rows: rowsOut };
}

// ── People ───────────────────────────────────────────────────────────────

export function getPerson(ctx: BrowseCtx, userId: number, personId: number): PersonDetail {
  const p = row<{
    id: number;
    name: string;
    profileId: number | null;
    knownFor: string | null;
    biography: string | null;
    birthday: string | null;
    placeOfBirth: string | null;
  }>(
    ctx,
    `SELECT id, name, profile_image_id AS profileId, known_for AS knownFor, biography, birthday, place_of_birth AS placeOfBirth
       FROM people WHERE id = ?`,
    personId,
  );
  if (!p) throw new HttpError(404, 'not_found', 'Person not found');
  const credits = rows<{ itemId: number; topId: number | null; kind: 'cast' | 'crew'; character: string | null; job: string | null; ord: number }>(
    ctx,
    `SELECT ip.item_id AS itemId,
            CASE WHEN i.kind IN ('episode', 'season') THEN COALESCE(i.show_id, i.parent_id) ELSE i.id END AS topId,
            ip.kind, ip.character, ip.job, ip.ord
       FROM item_people ip JOIN items i ON i.id = ip.item_id
      WHERE ip.person_id = ? ORDER BY ip.kind, ip.ord`,
    personId,
  );
  const merged = new Map<number, { character: string | null; job: string | null }>();
  for (const c of credits) {
    if (c.topId === null) continue;
    const cur = merged.get(c.topId) ?? { character: null, job: null };
    if (c.kind === 'cast' && !cur.character) cur.character = c.character;
    if (c.kind === 'crew' && !cur.job) cur.job = c.job;
    merged.set(c.topId, cur);
  }
  const visible = filterVisible(ctx, userId, merged.keys());
  const summaries = loadItemSummaries(ctx, userId, [...visible]);
  const itemsOut = [...visible]
    .map((id) => {
      const s = summaries.get(id);
      return s ? { ...s, ...merged.get(id)! } : null;
    })
    .filter((x): x is NonNullable<typeof x> => !!x)
    .sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || collator.compare(a.sortTitle, b.sortTitle));
  const img = p.profileId ? (loadImages(ctx, [p.profileId]).get(p.profileId) ?? null) : null;
  return {
    id: p.id,
    name: p.name,
    profile: img,
    knownFor: p.knownFor,
    biography: p.biography,
    birthday: p.birthday,
    placeOfBirth: p.placeOfBirth,
    items: itemsOut,
  };
}
