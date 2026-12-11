/**
 * Low-level batched reads shared by the browse, search, watch-state and playlist code.
 * Every function takes a list of ids and runs a fixed number of queries (no N+1).
 * Id lists are passed as one JSON parameter (`json_each`), so there is no SQLite
 * variable limit to worry about.
 */
import type Database from 'better-sqlite3';
import { inArray } from 'drizzle-orm';
import type { HdrFormat, ImageRef } from '@opex/shared';
import type { Ctx } from '../context';
import { items, type Item } from '../db/schema';

export type DbCtx = Pick<Ctx, 'db'>;

const stmtCache = new WeakMap<Database.Database, Map<string, Database.Statement>>();

function stmt(ctx: DbCtx, sql: string): Database.Statement {
  const client = ctx.db.$client;
  let cache = stmtCache.get(client);
  if (!cache) {
    cache = new Map();
    stmtCache.set(client, cache);
  }
  let s = cache.get(sql);
  if (!s) {
    s = client.prepare(sql);
    cache.set(sql, s);
  }
  return s;
}

export function rows<T>(ctx: DbCtx, sql: string, ...params: unknown[]): T[] {
  return stmt(ctx, sql).all(...params) as T[];
}
export function row<T>(ctx: DbCtx, sql: string, ...params: unknown[]): T | undefined {
  return stmt(ctx, sql).get(...params) as T | undefined;
}
export function run(ctx: DbCtx, sql: string, ...params: unknown[]): Database.RunResult {
  return stmt(ctx, sql).run(...params);
}

/** JSON array parameter for `IN (SELECT value FROM json_each(?))`. */
export const idsJson = (ids: Iterable<number>): string => JSON.stringify([...new Set(ids)]);
export const IN_IDS = '(SELECT value FROM json_each(?))';

/** SQL predicate: the item (alias) has at least one file that is not missing. */
export const availableFileSql = (alias: string): string =>
  `EXISTS (SELECT 1 FROM media_files af WHERE af.item_id = ${alias}.id AND af.missing_since IS NULL)`;

export const nowIso = (): string => new Date().toISOString();

// ── Items ────────────────────────────────────────────────────────────────

export function loadItemRows(ctx: DbCtx, ids: Iterable<number>): Map<number, Item> {
  const list = [...new Set(ids)];
  const out = new Map<number, Item>();
  for (let i = 0; i < list.length; i += 900) {
    const chunk = list.slice(i, i + 900);
    for (const r of ctx.db.select().from(items).where(inArray(items.id, chunk)).all()) out.set(r.id, r);
  }
  return out;
}

/** The show an item belongs to (itself for a show). */
export function showIdOf(item: Pick<Item, 'id' | 'kind' | 'showId' | 'parentId'>): number | null {
  if (item.kind === 'show') return item.id;
  if (item.kind === 'season') return item.showId ?? item.parentId;
  if (item.kind === 'episode') return item.showId;
  return null;
}

// ── Images ───────────────────────────────────────────────────────────────

export function loadImages(ctx: DbCtx, ids: Iterable<number | null | undefined>): Map<number, ImageRef> {
  const list = [...ids].filter((x): x is number => typeof x === 'number');
  const out = new Map<number, ImageRef>();
  if (!list.length) return out;
  for (const r of rows<ImageRef>(
    ctx,
    `SELECT id, blurhash, width, height FROM images WHERE id IN ${IN_IDS}`,
    idsJson(list),
  )) {
    out.set(r.id, { id: r.id, blurhash: r.blurhash, width: r.width, height: r.height });
  }
  return out;
}

// ── User state ───────────────────────────────────────────────────────────

export interface StateRow {
  itemId: number;
  positionS: number;
  durationS: number;
  watched: boolean;
  watchedAt: string | null;
  playCount: number;
  lastPlayedAt: string | null;
  hidden: boolean;
  updatedAt: string;
}

interface RawState extends Omit<StateRow, 'watched' | 'hidden'> {
  watched: number;
  hidden: number;
}

const STATE_COLS = `item_id AS itemId, position_s AS positionS, duration_s AS durationS, watched,
  watched_at AS watchedAt, play_count AS playCount, last_played_at AS lastPlayedAt,
  hidden_from_continue AS hidden, updated_at AS updatedAt`;

const toState = (r: RawState): StateRow => ({ ...r, watched: r.watched === 1, hidden: r.hidden === 1 });

export function loadStates(ctx: DbCtx, userId: number, ids: Iterable<number>): Map<number, StateRow> {
  const out = new Map<number, StateRow>();
  for (const r of rows<RawState>(
    ctx,
    `SELECT ${STATE_COLS} FROM user_item_state WHERE user_id = ? AND item_id IN ${IN_IDS}`,
    userId,
    idsJson(ids),
  )) {
    out.set(r.itemId, toState(r));
  }
  return out;
}

export function loadState(ctx: DbCtx, userId: number, itemId: number): StateRow | null {
  const r = row<RawState>(ctx, `SELECT ${STATE_COLS} FROM user_item_state WHERE user_id = ? AND item_id = ?`, userId, itemId);
  return r ? toState(r) : null;
}

/** Position is set and below the "watched" threshold (a re-watch of a watched item counts). */
export function isInProgress(s: Pick<StateRow, 'positionS' | 'durationS'> | null | undefined, thresholdPct: number): boolean {
  if (!s || s.positionS <= 0) return false;
  if (s.durationS <= 0) return true;
  return (s.positionS / s.durationS) * 100 < thresholdPct;
}

export function loadWatchlistIds(ctx: DbCtx, userId: number, ids: Iterable<number>): Set<number> {
  return new Set(
    rows<{ itemId: number }>(
      ctx,
      `SELECT item_id AS itemId FROM watchlist WHERE user_id = ? AND item_id IN ${IN_IDS}`,
      userId,
      idsJson(ids),
    ).map((r) => r.itemId),
  );
}

// ── Episodes and counts ──────────────────────────────────────────────────

export interface EpisodeRef {
  id: number;
  showId: number;
  seasonNumber: number | null;
  episodeNumber: number | null;
  episodeEnd: number | null;
  available: boolean;
  addedAt: string;
}

const seasonKey = (n: number | null): number => (n === null ? 1e9 : n === 0 ? 1e8 : n);

/** Show order: regular seasons ascending, then specials (season 0), then unknown. */
export function compareEpisodes(
  a: Pick<EpisodeRef, 'id' | 'seasonNumber' | 'episodeNumber'>,
  b: Pick<EpisodeRef, 'id' | 'seasonNumber' | 'episodeNumber'>,
): number {
  return (
    seasonKey(a.seasonNumber) - seasonKey(b.seasonNumber) ||
    (a.episodeNumber ?? 1e9) - (b.episodeNumber ?? 1e9) ||
    a.id - b.id
  );
}

/** Every episode of the given shows, sorted in show order. */
export function loadShowEpisodes(ctx: DbCtx, showIds: Iterable<number>): Map<number, EpisodeRef[]> {
  const out = new Map<number, EpisodeRef[]>();
  const list = rows<Omit<EpisodeRef, 'available'> & { available: number }>(
    ctx,
    `SELECT e.id, e.show_id AS showId, e.season_number AS seasonNumber, e.episode_number AS episodeNumber,
            e.episode_end AS episodeEnd, e.added_at AS addedAt, ${availableFileSql('e')} AS available
       FROM items e
      WHERE e.kind = 'episode' AND e.show_id IN ${IN_IDS}`,
    idsJson(showIds),
  );
  for (const r of list) {
    const ep: EpisodeRef = { ...r, available: r.available === 1 };
    const arr = out.get(ep.showId);
    if (arr) arr.push(ep);
    else out.set(ep.showId, [ep]);
  }
  for (const arr of out.values()) arr.sort(compareEpisodes);
  return out;
}

export interface EpCounts {
  total: number;
  watched: number;
  /** Started but not watched. */
  inProgress: number;
}
export interface ShowCounts extends EpCounts {
  seasons: Map<number, EpCounts>;
}

/**
 * Episode counts per show and per season, for the user. Only episodes that are
 * available (a file that isn't missing) or that carry the user's state count.
 * Show-level totals exclude specials (season 0) unless the show only has specials.
 */
export function loadShowCounts(ctx: DbCtx, userId: number, showIds: Iterable<number>): Map<number, ShowCounts> {
  const out = new Map<number, ShowCounts>();
  const list = rows<{ showId: number; seasonNumber: number | null; total: number; watched: number; inProgress: number }>(
    ctx,
    `SELECT e.show_id AS showId, e.season_number AS seasonNumber, COUNT(*) AS total,
            SUM(CASE WHEN s.watched = 1 THEN 1 ELSE 0 END) AS watched,
            SUM(CASE WHEN COALESCE(s.watched, 0) = 0 AND s.position_s > 0 THEN 1 ELSE 0 END) AS inProgress
       FROM items e
       LEFT JOIN user_item_state s ON s.item_id = e.id AND s.user_id = ?
      WHERE e.kind = 'episode' AND e.show_id IN ${IN_IDS}
        AND (${availableFileSql('e')} OR s.item_id IS NOT NULL)
      GROUP BY e.show_id, e.season_number`,
    userId,
    idsJson(showIds),
  );
  for (const r of list) {
    let sc = out.get(r.showId);
    if (!sc) {
      sc = { total: 0, watched: 0, inProgress: 0, seasons: new Map() };
      out.set(r.showId, sc);
    }
    sc.seasons.set(r.seasonNumber ?? -1, { total: r.total, watched: r.watched, inProgress: r.inProgress });
  }
  for (const sc of out.values()) {
    const regular = [...sc.seasons.entries()].filter(([n]) => n > 0);
    const use = regular.length ? regular : [...sc.seasons.entries()];
    for (const [, c] of use) {
      sc.total += c.total;
      sc.watched += c.watched;
      sc.inProgress += c.inProgress;
    }
  }
  return out;
}

// ── Files ────────────────────────────────────────────────────────────────

export interface FileFacts {
  fileId: number;
  durationS: number | null;
  width: number | null;
  height: number | null;
  hdr: HdrFormat | null;
  maxChannels: number | null;
  available: boolean;
  size: number;
}

/** The best file per item: available first, then highest resolution, then largest. */
export function loadBestFiles(ctx: DbCtx, itemIds: Iterable<number>): Map<number, FileFacts> {
  const list = rows<{
    itemId: number;
    fileId: number;
    durationS: number | null;
    size: number;
    missingSince: string | null;
    width: number | null;
    height: number | null;
    hdr: HdrFormat | null;
    maxChannels: number | null;
  }>(
    ctx,
    `SELECT f.item_id AS itemId, f.id AS fileId, f.duration AS durationS, f.size, f.missing_since AS missingSince,
            (SELECT v.width FROM media_streams v WHERE v.file_id = f.id AND v.type = 'video' ORDER BY v.idx LIMIT 1) AS width,
            (SELECT v.height FROM media_streams v WHERE v.file_id = f.id AND v.type = 'video' ORDER BY v.idx LIMIT 1) AS height,
            (SELECT v.hdr FROM media_streams v WHERE v.file_id = f.id AND v.type = 'video' ORDER BY v.idx LIMIT 1) AS hdr,
            (SELECT MAX(a.channels) FROM media_streams a WHERE a.file_id = f.id AND a.type = 'audio') AS maxChannels
       FROM media_files f
      WHERE f.item_id IN ${IN_IDS}`,
    idsJson(itemIds),
  );
  const out = new Map<number, FileFacts>();
  const better = (a: FileFacts, b: FileFacts) =>
    Number(a.available) - Number(b.available) || (a.height ?? 0) - (b.height ?? 0) || a.size - b.size;
  for (const r of list) {
    const f: FileFacts = {
      fileId: r.fileId,
      durationS: r.durationS,
      width: r.width,
      height: r.height,
      hdr: r.hdr,
      maxChannels: r.maxChannels,
      available: r.missingSince === null,
      size: r.size,
    };
    const cur = out.get(r.itemId);
    if (!cur || better(f, cur) > 0) out.set(r.itemId, f);
  }
  return out;
}

// ── Day-stable randomness ────────────────────────────────────────────────

/** FNV-1a 32-bit hash: a random-but-stable ordering key. */
export function stableHash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export const dayKey = (d = new Date()): string => d.toISOString().slice(0, 10);
