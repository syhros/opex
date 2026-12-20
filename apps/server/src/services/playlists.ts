/**
 * Playlists (spec §8): any mix of films, episodes, seasons and shows. Season/show
 * entries expand into their available episodes in show order (a show entry covers
 * its regular seasons; a season-0 entry covers the specials). Every function is
 * scoped to the owner: another user's playlist is a 404.
 */
import fs from 'node:fs';
import path from 'node:path';
import type {
  ImageRef,
  ItemSummary,
  PlaylistDetail,
  PlaylistEntryDto,
  PlaylistItemProgress,
  PlaylistQueue,
  PlaylistSummary,
  ProgressInput,
  QueueItem,
} from '@opex/shared';
import { viewerOf } from '../access/viewer';
import { HttpError } from '../auth/auth';
import type { Ctx } from '../context';
import { loadItemSummaries } from '../dto/items';
import { encodeUpload, ensureImageLocal, upsertImage } from '../metadata/artwork';
import {
  IN_IDS,
  idsJson,
  loadBestFiles,
  loadImages,
  loadItemRows,
  loadShowEpisodes,
  nowIso,
  row,
  rows,
  run,
  showIdOf,
} from '../dto/queries';

type PlCtx = Pick<Ctx, 'db' | 'settings' | 'events' | 'config'>;

interface PlaylistRow {
  id: number;
  userId: number;
  name: string;
  description: string | null;
  coverImageId: number | null;
  logoImageId: number | null;
  resumeEntryId: number | null;
  resumeItemId: number | null;
  updatedAt: string;
}

interface EntryRow {
  id: number;
  playlistId: number;
  itemId: number;
  position: number;
  collapsed: boolean;
}

interface ExpandedEntry extends EntryRow {
  kind: 'movie' | 'show' | 'season' | 'episode';
  /** Playable movies/episodes this entry covers, in order. */
  leafIds: number[];
}

interface LeafInfo {
  durationS: number;
}

/** A playlist's progress for one leaf, plus when it was last played (for Resume). */
interface ProgressRow extends PlaylistItemProgress {
  lastPlayedAt: string | null;
}

const PLAYLIST_COLS = `id, user_id AS userId, name, description, cover_image_id AS coverImageId, logo_image_id AS logoImageId,
  resume_entry_id AS resumeEntryId, resume_item_id AS resumeItemId, updated_at AS updatedAt`;

function getOwned(ctx: Pick<Ctx, 'db'>, userId: number, playlistId: number): PlaylistRow {
  const p = row<PlaylistRow>(ctx, `SELECT ${PLAYLIST_COLS} FROM playlists WHERE id = ? AND user_id = ?`, playlistId, userId);
  if (!p) throw new HttpError(404, 'not_found', 'Playlist not found');
  return p;
}

function loadEntries(ctx: Pick<Ctx, 'db'>, playlistIds: number[]): EntryRow[] {
  return rows<Omit<EntryRow, 'collapsed'> & { collapsed: number }>(
    ctx,
    `SELECT id, playlist_id AS playlistId, item_id AS itemId, position, collapsed
       FROM playlist_entries WHERE playlist_id IN ${IN_IDS} ORDER BY playlist_id, position, id`,
    idsJson(playlistIds),
  ).map((e) => ({ ...e, collapsed: e.collapsed === 1 }));
}

interface Expansion {
  entries: Map<number, ExpandedEntry[]>;
  leaves: Map<number, LeafInfo>;
  /** Playlist id → item id → that playlist's progress. */
  progress: Map<number, Map<number, ProgressRow>>;
  /** Mosaic poster per entry item (show poster for episodes/seasons when missing). */
  posterOf: Map<number, number | null>;
}

/** Expand the entries of several playlists in a fixed number of queries. */
/** Of these ids, the items this user may see (their libraries and age limit). */
function seeable(ctx: PlCtx, userId: number, ids: number[]): Set<number> {
  if (!ids.length) return new Set();
  const a = viewerOf(ctx, userId).itemsSql('i');
  return new Set(rows<{ id: number }>(ctx, `SELECT i.id FROM items i WHERE i.id IN ${IN_IDS}${a.sql}`, idsJson(ids), ...a.args).map((r) => r.id));
}

function expand(ctx: PlCtx, userId: number, playlistIds: number[]): Expansion {
  // Titles the user can no longer see (limits set after they were added) don't count
  // towards anything: not the list, the totals, the cover or Resume.
  const all = loadEntries(ctx, playlistIds);
  const ok = seeable(ctx, userId, [...new Set(all.map((e) => e.itemId))]);
  const entryRows = all.filter((e) => ok.has(e.itemId));
  const itemRows = loadItemRows(ctx, entryRows.map((e) => e.itemId));
  const showIds = new Set<number>();
  for (const it of itemRows.values()) {
    const s = showIdOf(it);
    if (s !== null && it.kind !== 'movie') showIds.add(s);
  }
  const episodes = loadShowEpisodes(ctx, [...showIds]);
  const showRows = loadItemRows(ctx, [...showIds].filter((id) => !itemRows.has(id)));
  const leafCandidates = new Set<number>();
  for (const it of itemRows.values()) if (it.kind === 'movie' || it.kind === 'episode') leafCandidates.add(it.id);
  const files = loadBestFiles(ctx, leafCandidates);

  const entries = new Map<number, ExpandedEntry[]>();
  const posterOf = new Map<number, number | null>();
  for (const e of entryRows) {
    const it = itemRows.get(e.itemId);
    if (!it) continue;
    let leafIds: number[] = [];
    const showId = showIdOf(it);
    const show = showId !== null ? (itemRows.get(showId) ?? showRows.get(showId)) : undefined;
    if (it.kind === 'movie' || it.kind === 'episode') {
      if (files.get(it.id)?.available) leafIds = [it.id];
    } else {
      let eps = (episodes.get(showId ?? -1) ?? []).filter((ep) => ep.available);
      if (it.kind === 'season') eps = eps.filter((ep) => ep.seasonNumber === it.seasonNumber);
      else {
        const regular = eps.filter((ep) => ep.seasonNumber !== 0);
        if (regular.length) eps = regular;
      }
      leafIds = eps.map((ep) => ep.id);
    }
    const list = entries.get(e.playlistId) ?? [];
    list.push({ ...e, kind: it.kind, leafIds });
    entries.set(e.playlistId, list);
    let poster: number | null;
    if (it.kind === 'movie' || it.kind === 'show') poster = it.posterId;
    else if (it.kind === 'season') poster = it.posterId ?? show?.posterId ?? null;
    else poster = show?.posterId ?? it.stillId ?? null;
    posterOf.set(it.id, poster);
  }

  // Durations + remaining time per leaf.
  const allLeaves = new Set<number>();
  for (const list of entries.values()) for (const e of list) for (const id of e.leafIds) allLeaves.add(id);
  const leafFiles = loadBestFiles(ctx, [...allLeaves].filter((id) => !files.has(id)));
  const runtimes = new Map(
    rows<{ id: number; runtimeMin: number | null }>(ctx, `SELECT id, runtime_min AS runtimeMin FROM items WHERE id IN ${IN_IDS}`, idsJson(allLeaves)).map(
      (r) => [r.id, r.runtimeMin],
    ),
  );
  const leaves = new Map<number, LeafInfo>();
  for (const id of allLeaves) {
    const f = files.get(id) ?? leafFiles.get(id);
    leaves.set(id, { durationS: Math.round(f?.durationS ?? (runtimes.get(id) ?? 0) * 60) });
  }
  return { entries, leaves, posterOf, progress: loadProgress(ctx, playlistIds) };
}

function loadProgress(ctx: Pick<Ctx, 'db'>, playlistIds: number[]): Map<number, Map<number, ProgressRow>> {
  const out = new Map<number, Map<number, ProgressRow>>();
  for (const r of rows<{ playlistId: number; itemId: number; positionS: number; durationS: number | null; watched: number; lastPlayedAt: string | null }>(
    ctx,
    `SELECT playlist_id AS playlistId, item_id AS itemId, position_s AS positionS, duration_s AS durationS, watched, last_played_at AS lastPlayedAt
       FROM playlist_progress WHERE playlist_id IN ${IN_IDS}`,
    idsJson(playlistIds),
  )) {
    const m = out.get(r.playlistId) ?? new Map<number, ProgressRow>();
    m.set(r.itemId, { positionS: r.positionS, durationS: r.durationS, watched: r.watched === 1, lastPlayedAt: r.lastPlayedAt });
    out.set(r.playlistId, m);
  }
  return out;
}

/** Seconds left of a leaf in a playlist (its own progress, not the title's). */
function leafRemaining(durationS: number, pr: PlaylistItemProgress | undefined): number {
  if (!pr) return durationS;
  if (pr.watched) return 0;
  return Math.max(0, Math.round(durationS - (pr.positionS || 0)));
}

/**
 * Where Resume goes: the last film/episode played from this playlist if it isn't finished,
 * else the first unwatched one after it (wrapping round). null when everything is watched.
 */
export function pickResume(leaves: { entryId: number; itemId: number }[], progress: Map<number, ProgressRow> | undefined): number | null {
  if (!leaves.length) return null;
  const pr = (i: number) => progress?.get(leaves[i]!.itemId);
  let last = -1;
  let lastAt = '';
  leaves.forEach((_, i) => {
    const at = pr(i)?.lastPlayedAt;
    if (at && at > lastAt) {
      lastAt = at;
      last = i;
    }
  });
  if (last >= 0 && !pr(last)!.watched) return last;
  for (let k = 0; k < leaves.length; k++) {
    const i = (last + 1 + k) % leaves.length;
    if (!pr(i)?.watched) return i;
  }
  return null;
}

function flatLeaves(list: ExpandedEntry[]): { entryId: number; itemId: number }[] {
  return list.flatMap((e) => e.leafIds.map((itemId) => ({ entryId: e.id, itemId })));
}

/** The item Resume plays, per playlist (one batched summary load). */
function nextItems(ctx: PlCtx, userId: number, playlistsList: PlaylistRow[], ex: Expansion): Map<number, ItemSummary | null> {
  const want = new Map<number, number>();
  for (const p of playlistsList) {
    const leaves = flatLeaves(ex.entries.get(p.id) ?? []);
    const i = pickResume(leaves, ex.progress.get(p.id));
    if (i !== null) want.set(p.id, leaves[i]!.itemId);
  }
  const summaries = loadItemSummaries(ctx, userId, new Set(want.values()));
  return new Map(playlistsList.map((p) => [p.id, want.has(p.id) ? (summaries.get(want.get(p.id)!) ?? null) : null]));
}

function progressRecord(m: Map<number, ProgressRow> | undefined): Record<number, PlaylistItemProgress> {
  const out: Record<number, PlaylistItemProgress> = {};
  for (const [id, r] of m ?? []) out[id] = { positionS: r.positionS, durationS: r.durationS, watched: r.watched };
  return out;
}

function summarize(p: PlaylistRow, ex: Expansion, images: Map<number, ImageRef>, nextItem: ItemSummary | null): PlaylistSummary {
  const list = ex.entries.get(p.id) ?? [];
  const progress = ex.progress.get(p.id);
  let itemCount = 0;
  let watchedCount = 0;
  let totalRuntimeS = 0;
  let remainingS = 0;
  const mosaic: ImageRef[] = [];
  for (const e of list) {
    for (const id of e.leafIds) {
      itemCount++;
      const d = ex.leaves.get(id)?.durationS ?? 0;
      totalRuntimeS += d;
      remainingS += leafRemaining(d, progress?.get(id));
      if (progress?.get(id)?.watched) watchedCount++;
    }
    const poster = ex.posterOf.get(e.itemId);
    if (poster && mosaic.length < 4 && !mosaic.some((m) => m.id === poster)) {
      const ref = images.get(poster);
      if (ref) mosaic.push(ref);
    }
  }
  const custom = p.coverImageId ? (images.get(p.coverImageId) ?? null) : null;
  const logo = p.logoImageId ? (images.get(p.logoImageId) ?? null) : null;
  const leaves = flatLeaves(list);
  const ni = pickResume(leaves, progress);
  const nextLeaf = ni !== null ? leaves[ni]! : null;
  const np = nextLeaf ? progress?.get(nextLeaf.itemId) : undefined;
  return {
    id: p.id,
    name: p.name,
    description: p.description,
    itemCount,
    watchedCount,
    totalRuntimeS,
    remainingS,
    cover: { custom, mosaic },
    logo,
    next:
      nextLeaf && nextItem
        ? {
            entryId: nextLeaf.entryId,
            item: nextItem,
            positionS: np && !np.watched ? np.positionS : 0,
            durationS: ex.leaves.get(nextLeaf.itemId)?.durationS ?? 0,
            started: !!np && !np.watched && np.positionS > 0,
          }
        : null,
    hero: custom ?? nextItem?.backdrop ?? nextItem?.still ?? mosaic[0] ?? null,
    // The next title's logo only goes with the next title's background, not over a custom one.
    heroLogo: logo ?? (custom ? null : (nextItem?.logo ?? null)),
    updatedAt: p.updatedAt,
  };
}

function imagesFor(ctx: Pick<Ctx, 'db'>, playlistsList: PlaylistRow[], ex: Expansion): Map<number, ImageRef> {
  return loadImages(ctx, [...playlistsList.flatMap((p) => [p.coverImageId, p.logoImageId]), ...ex.posterOf.values()]);
}

export function listPlaylists(ctx: PlCtx, userId: number): PlaylistSummary[] {
  const list = rows<PlaylistRow>(ctx, `SELECT ${PLAYLIST_COLS} FROM playlists WHERE user_id = ? ORDER BY updated_at DESC, id DESC`, userId);
  if (!list.length) return [];
  const ex = expand(ctx, userId, list.map((p) => p.id));
  const images = imagesFor(ctx, list, ex);
  const next = nextItems(ctx, userId, list, ex);
  return list.map((p) => summarize(p, ex, images, next.get(p.id) ?? null));
}

export function getPlaylist(ctx: PlCtx, userId: number, playlistId: number): PlaylistDetail {
  const p = getOwned(ctx, userId, playlistId);
  const ex = expand(ctx, userId, [p.id]);
  const images = imagesFor(ctx, [p], ex);
  const list = ex.entries.get(p.id) ?? [];
  const summaryIds = new Set<number>();
  for (const e of list) {
    summaryIds.add(e.itemId);
    if (e.kind === 'season' || e.kind === 'show') for (const id of e.leafIds) summaryIds.add(id);
  }
  const next = nextItems(ctx, userId, [p], ex).get(p.id) ?? null;
  const summaries = loadItemSummaries(ctx, userId, summaryIds);
  const progress = ex.progress.get(p.id);
  const entries: PlaylistEntryDto[] = [];
  for (const e of list) {
    const item = summaries.get(e.itemId);
    if (!item) continue;
    entries.push({
      id: e.id,
      position: e.position,
      collapsed: e.collapsed,
      item,
      episodes:
        e.kind === 'season' || e.kind === 'show'
          ? e.leafIds.map((id) => summaries.get(id)).filter((x): x is ItemSummary => !!x)
          : [],
      runtimeS: e.leafIds.reduce((n, id) => n + (ex.leaves.get(id)?.durationS ?? 0), 0),
      remainingS: e.leafIds.reduce((n, id) => n + leafRemaining(ex.leaves.get(id)?.durationS ?? 0, progress?.get(id)), 0),
    });
  }
  const summary = summarize(p, ex, images, next);
  return {
    ...summary,
    entries,
    resume: summary.next ? { entryId: summary.next.entryId, itemId: summary.next.item.id } : null,
    progress: progressRecord(progress),
  };
}

function touch(ctx: PlCtx, userId: number, playlistId: number): void {
  run(ctx, `UPDATE playlists SET updated_at = ? WHERE id = ?`, nowIso(), playlistId);
  ctx.events.publish(userId, { type: 'playlist-changed', playlistId });
}

export function createPlaylist(ctx: PlCtx, userId: number, input: { name: string; description?: string | null }): PlaylistDetail {
  const now = nowIso();
  const r = run(
    ctx,
    `INSERT INTO playlists (user_id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
    userId,
    input.name,
    input.description || null,
    now,
    now,
  );
  const id = Number(r.lastInsertRowid);
  ctx.events.publish(userId, { type: 'playlist-changed', playlistId: id });
  return getPlaylist(ctx, userId, id);
}

export function updatePlaylist(
  ctx: PlCtx,
  userId: number,
  playlistId: number,
  patch: { name?: string; description?: string | null },
): PlaylistDetail {
  getOwned(ctx, userId, playlistId);
  if (patch.name !== undefined) run(ctx, `UPDATE playlists SET name = ? WHERE id = ?`, patch.name, playlistId);
  if (patch.description !== undefined) run(ctx, `UPDATE playlists SET description = ? WHERE id = ?`, patch.description || null, playlistId);
  touch(ctx, userId, playlistId);
  return getPlaylist(ctx, userId, playlistId);
}

export function deletePlaylist(ctx: PlCtx, userId: number, playlistId: number): void {
  const p = getOwned(ctx, userId, playlistId);
  run(ctx, `DELETE FROM playlists WHERE id = ?`, playlistId);
  if (p.coverImageId) deleteCoverImage(ctx, p.coverImageId);
  ctx.events.publish(userId, { type: 'playlist-changed', playlistId });
}

export function addEntries(ctx: PlCtx, userId: number, playlistId: number, itemIds: number[], collapsed = false): PlaylistDetail {
  getOwned(ctx, userId, playlistId);
  const found = loadItemRows(ctx, itemIds);
  const ok = seeable(ctx, userId, [...found.keys()]);
  const missing = itemIds.filter((id) => !found.has(id) || !ok.has(id));
  if (missing.length) throw new HttpError(400, 'unknown_items', 'Some items do not exist', { itemIds: missing });
  ctx.db.$client.transaction(() => {
    let pos = row<{ p: number | null }>(ctx, `SELECT MAX(position) AS p FROM playlist_entries WHERE playlist_id = ?`, playlistId)?.p ?? 0;
    const now = nowIso();
    for (const id of itemIds) {
      const kind = found.get(id)!.kind;
      pos = Math.floor(pos) + 1;
      run(
        ctx,
        `INSERT INTO playlist_entries (playlist_id, item_id, position, collapsed, added_at) VALUES (?, ?, ?, ?, ?)`,
        playlistId,
        id,
        pos,
        collapsed && (kind === 'season' || kind === 'show') ? 1 : 0,
        now,
      );
    }
  })();
  touch(ctx, userId, playlistId);
  return getPlaylist(ctx, userId, playlistId);
}

export function reorderEntries(ctx: PlCtx, userId: number, playlistId: number, entryIds: number[]): PlaylistDetail {
  getOwned(ctx, userId, playlistId);
  const all = loadEntries(ctx, [playlistId]);
  // The user orders what they can see; entries hidden from them keep their place after those.
  const ok = seeable(ctx, userId, [...new Set(all.map((e) => e.itemId))]);
  const current = all.filter((e) => ok.has(e.itemId)).map((e) => e.id);
  const hidden = all.filter((e) => !ok.has(e.itemId)).map((e) => e.id);
  const given = new Set(entryIds);
  const valid = given.size === entryIds.length && entryIds.length === current.length && current.every((id) => given.has(id));
  if (!valid) {
    throw new HttpError(400, 'invalid_order', 'entryIds must list every entry of the playlist exactly once', {
      expected: current.length,
    });
  }
  ctx.db.$client.transaction(() => {
    [...entryIds, ...hidden].forEach((id, i) => run(ctx, `UPDATE playlist_entries SET position = ? WHERE id = ? AND playlist_id = ?`, i + 1, id, playlistId));
  })();
  touch(ctx, userId, playlistId);
  return getPlaylist(ctx, userId, playlistId);
}

/** Remove entries (ids that aren't in the playlist are ignored). */
export function removeEntries(ctx: PlCtx, userId: number, playlistId: number, entryIds: number[]): PlaylistDetail {
  const p = getOwned(ctx, userId, playlistId);
  ctx.db.$client.transaction(() => {
    run(ctx, `DELETE FROM playlist_entries WHERE playlist_id = ? AND id IN ${IN_IDS}`, playlistId, idsJson(entryIds));
    if (p.resumeEntryId !== null && entryIds.includes(p.resumeEntryId)) {
      run(ctx, `UPDATE playlists SET resume_entry_id = NULL, resume_item_id = NULL WHERE id = ?`, playlistId);
    }
  })();
  touch(ctx, userId, playlistId);
  return getPlaylist(ctx, userId, playlistId);
}

export function patchEntry(ctx: PlCtx, userId: number, playlistId: number, entryId: number, collapsed: boolean): PlaylistDetail {
  getOwned(ctx, userId, playlistId);
  const r = run(ctx, `UPDATE playlist_entries SET collapsed = ? WHERE id = ? AND playlist_id = ?`, collapsed ? 1 : 0, entryId, playlistId);
  if (r.changes === 0) throw new HttpError(404, 'not_found', 'Entry not found');
  touch(ctx, userId, playlistId);
  return getPlaylist(ctx, userId, playlistId);
}

/**
 * The play queue: every playable item in order (seasons/shows expanded, episodes
 * without an available file skipped). resumeIndex = the saved resume point, else
 * the first item not yet watched, else 0.
 */
export function getQueue(ctx: PlCtx, userId: number, playlistId: number): PlaylistQueue {
  const p = getOwned(ctx, userId, playlistId);
  const ex = expand(ctx, userId, [p.id]);
  const list = ex.entries.get(p.id) ?? [];
  const summaries = loadItemSummaries(ctx, userId, list.flatMap((e) => e.leafIds));
  const items: QueueItem[] = [];
  for (const e of list) {
    for (const id of e.leafIds) {
      const item = summaries.get(id);
      if (item) items.push({ entryId: e.id, item });
    }
  }
  const progress = ex.progress.get(p.id);
  const resumeIndex = pickResume(
    items.map((q) => ({ entryId: q.entryId, itemId: q.item.id })),
    progress,
  );
  return { playlistId: p.id, name: p.name, items, resumeIndex: resumeIndex ?? 0, progress: progressRecord(progress) };
}

/**
 * A progress report for something played from a playlist, kept as the playlist's own
 * progress. Finishing it also counts in the title's own history (the caller marks it
 * watched there), but a half-watched playlist item never shows in Continue Watching.
 */
export function recordPlaylistProgress(
  ctx: PlCtx,
  userId: number,
  input: ProgressInput & { playlistId: number },
): { positionS: number; durationS: number; watched: boolean; reached: boolean } {
  getOwned(ctx, userId, input.playlistId);
  const threshold = ctx.settings.get().markWatchedPercent;
  const prev = row<{ durationS: number | null }>(
    ctx,
    `SELECT duration_s AS durationS FROM playlist_progress WHERE playlist_id = ? AND item_id = ?`,
    input.playlistId,
    input.itemId,
  );
  const durationS = input.durationS > 0 ? input.durationS : (prev?.durationS ?? 0);
  const position = durationS > 0 ? Math.min(input.positionS, durationS) : input.positionS;
  const reached = input.creditsReached === true || (durationS > 0 && (position / durationS) * 100 >= threshold);
  // Playing an item again makes it the current one (unwatched until it reaches the end).
  const positionS = reached ? 0 : position;
  const now = nowIso();
  run(
    ctx,
    `INSERT INTO playlist_progress (playlist_id, item_id, position_s, duration_s, watched, last_played_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (playlist_id, item_id) DO UPDATE SET position_s = excluded.position_s, duration_s = excluded.duration_s,
       watched = excluded.watched, last_played_at = excluded.last_played_at, updated_at = excluded.updated_at`,
    input.playlistId,
    input.itemId,
    positionS,
    durationS || null,
    reached ? 1 : 0,
    now,
    now,
  );
  if (input.state !== 'playing' || reached) ctx.events.publish(userId, { type: 'playlist-changed', playlistId: input.playlistId });
  return { positionS, durationS, watched: reached, reached };
}

/** The playlist's resume position for an item (seconds; 0 = from the start). */
export function playlistResumePosition(ctx: Pick<Ctx, 'db'>, userId: number, playlistId: number, itemId: number): number {
  const r = row<{ positionS: number; watched: number }>(
    ctx,
    `SELECT pp.position_s AS positionS, pp.watched FROM playlist_progress pp JOIN playlists p ON p.id = pp.playlist_id
      WHERE pp.playlist_id = ? AND pp.item_id = ? AND p.user_id = ?`,
    playlistId,
    itemId,
    userId,
  );
  if (!r || r.watched === 1) return 0;
  return Math.max(0, r.positionS);
}

/** Mark whole entries and/or single episodes watched (or not) in a playlist. */
export function setPlaylistWatched(
  ctx: PlCtx,
  userId: number,
  playlistId: number,
  input: { entryIds: number[]; itemIds: number[]; watched: boolean },
): PlaylistDetail {
  getOwned(ctx, userId, playlistId);
  const ex = expand(ctx, userId, [playlistId]);
  const list = ex.entries.get(playlistId) ?? [];
  const inPlaylist = new Set(list.flatMap((e) => e.leafIds));
  const targets = new Set<number>([
    ...list.filter((e) => input.entryIds.includes(e.id)).flatMap((e) => e.leafIds),
    ...input.itemIds.filter((id) => inPlaylist.has(id)),
  ]);
  const now = nowIso();
  ctx.db.$client.transaction(() => {
    for (const id of targets) {
      run(
        ctx,
        `INSERT INTO playlist_progress (playlist_id, item_id, position_s, duration_s, watched, updated_at) VALUES (?, ?, 0, ?, ?, ?)
         ON CONFLICT (playlist_id, item_id) DO UPDATE SET position_s = 0, watched = excluded.watched, updated_at = excluded.updated_at`,
        playlistId,
        id,
        ex.leaves.get(id)?.durationS || null,
        input.watched ? 1 : 0,
        now,
      );
    }
  })();
  touch(ctx, userId, playlistId);
  return getPlaylist(ctx, userId, playlistId);
}

export function setResume(ctx: PlCtx, userId: number, playlistId: number, entryId: number, itemId: number): void {
  getOwned(ctx, userId, playlistId);
  const ex = expand(ctx, userId, [playlistId]);
  const entry = (ex.entries.get(playlistId) ?? []).find((e) => e.id === entryId);
  if (!entry) throw new HttpError(404, 'not_found', 'Entry not found');
  if (!entry.leafIds.includes(itemId) && entry.itemId !== itemId) {
    throw new HttpError(400, 'bad_item', 'The item is not part of that entry');
  }
  // The chosen item becomes the current one: Resume goes there (unwatched, at its position).
  const now = nowIso();
  run(
    ctx,
    `INSERT INTO playlist_progress (playlist_id, item_id, position_s, duration_s, watched, last_played_at, updated_at)
     VALUES (?, ?, 0, ?, 0, ?, ?)
     ON CONFLICT (playlist_id, item_id) DO UPDATE SET watched = 0, last_played_at = excluded.last_played_at, updated_at = excluded.updated_at`,
    playlistId,
    itemId,
    ex.leaves.get(itemId)?.durationS || null,
    now,
    now,
  );
  run(ctx, `UPDATE playlists SET resume_entry_id = ?, resume_item_id = ? WHERE id = ?`, entryId, itemId, playlistId);
  ctx.events.publish(userId, { type: 'playlist-changed', playlistId });
}

// ── Covers ───────────────────────────────────────────────────────────────

const COVER_MAX = 2048;

/** Validate an uploaded image, store it as JPEG under <dataDir>/covers and set it as the cover. */
export async function setCover(ctx: PlCtx, userId: number, playlistId: number, upload: Buffer): Promise<PlaylistDetail> {
  const p = getOwned(ctx, userId, playlistId);
  const jpeg = await encodeUpload(upload, { maxWidth: COVER_MAX, maxHeight: COVER_MAX, format: 'jpeg', quality: 85 });
  const { hash, blurhash } = jpeg;
  const dir = path.join(ctx.config.dataDir, 'covers');
  fs.mkdirSync(dir, { recursive: true });
  const localPath = path.join(dir, `${hash}.jpg`);
  fs.writeFileSync(localPath, jpeg.data);

  const img = row<{ id: number }>(
    ctx,
    `INSERT INTO images (type, source_path, local_path, width, height, blurhash) VALUES ('cover', ?, ?, ?, ?, ?)
     ON CONFLICT (source_path, type) DO UPDATE SET local_path = excluded.local_path, width = excluded.width,
       height = excluded.height, blurhash = excluded.blurhash
     RETURNING id`,
    `upload:${hash}`,
    localPath,
    jpeg.width,
    jpeg.height,
    blurhash,
  )!;
  run(ctx, `UPDATE playlists SET cover_image_id = ? WHERE id = ?`, img.id, playlistId);
  if (p.coverImageId && p.coverImageId !== img.id) deleteCoverImage(ctx, p.coverImageId);
  touch(ctx, userId, playlistId);
  return getPlaylist(ctx, userId, playlistId);
}

export function clearCover(ctx: PlCtx, userId: number, playlistId: number): PlaylistDetail {
  const p = getOwned(ctx, userId, playlistId);
  run(ctx, `UPDATE playlists SET cover_image_id = NULL WHERE id = ?`, playlistId);
  if (p.coverImageId) deleteCoverImage(ctx, p.coverImageId);
  touch(ctx, userId, playlistId);
  return getPlaylist(ctx, userId, playlistId);
}

/** Upload a logo (kept with its transparency, as PNG) for the playlist. */
export async function setLogoUpload(ctx: PlCtx, userId: number, playlistId: number, upload: Buffer): Promise<PlaylistDetail> {
  const p = getOwned(ctx, userId, playlistId);
  const png = await encodeUpload(upload, { maxWidth: 1600, maxHeight: 800, format: 'png' });
  const { hash } = png;
  const dir = path.join(ctx.config.dataDir, 'covers');
  fs.mkdirSync(dir, { recursive: true });
  const localPath = path.join(dir, `${hash}.png`);
  fs.writeFileSync(localPath, png.data);
  const img = row<{ id: number }>(
    ctx,
    `INSERT INTO images (type, source_path, local_path, width, height) VALUES ('cover', ?, ?, ?, ?)
     ON CONFLICT (source_path, type) DO UPDATE SET local_path = excluded.local_path, width = excluded.width, height = excluded.height
     RETURNING id`,
    `upload-logo:${hash}`,
    localPath,
    png.width,
    png.height,
  )!;
  run(ctx, `UPDATE playlists SET logo_image_id = ? WHERE id = ?`, img.id, playlistId);
  if (p.logoImageId && p.logoImageId !== img.id) deleteCoverImage(ctx, p.logoImageId);
  touch(ctx, userId, playlistId);
  return getPlaylist(ctx, userId, playlistId);
}

/**
 * Use TMDB artwork (any film or show's backdrop or logo) as the playlist's background or
 * logo. The image is cached like a title's artwork.
 */
export async function setArtFromTmdb(ctx: Ctx, userId: number, playlistId: number, slot: 'hero' | 'logo', tmdbPath: string): Promise<PlaylistDetail> {
  const p = getOwned(ctx, userId, playlistId);
  const id = upsertImage(ctx, { type: slot === 'hero' ? 'backdrop' : 'logo', sourcePath: tmdbPath });
  try {
    if (!(await ensureImageLocal(ctx, id))) throw new Error('missing');
  } catch {
    throw new HttpError(502, 'image_unavailable', 'That image couldn’t be downloaded from TMDB');
  }
  const col = slot === 'hero' ? 'cover_image_id' : 'logo_image_id';
  const prev = slot === 'hero' ? p.coverImageId : p.logoImageId;
  run(ctx, `UPDATE playlists SET ${col} = ? WHERE id = ?`, id, playlistId);
  if (prev && prev !== id) deleteCoverImage(ctx, prev);
  touch(ctx, userId, playlistId);
  return getPlaylist(ctx, userId, playlistId);
}

export function clearLogo(ctx: PlCtx, userId: number, playlistId: number): PlaylistDetail {
  const p = getOwned(ctx, userId, playlistId);
  run(ctx, `UPDATE playlists SET logo_image_id = NULL WHERE id = ?`, playlistId);
  if (p.logoImageId) deleteCoverImage(ctx, p.logoImageId);
  touch(ctx, userId, playlistId);
  return getPlaylist(ctx, userId, playlistId);
}

/** Delete an uploaded image (row + file) once no playlist uses it. TMDB artwork is left cached. */
function deleteCoverImage(ctx: Pick<Ctx, 'db'>, imageId: number): void {
  const used = row<{ n: number }>(ctx, `SELECT count(*) AS n FROM playlists WHERE cover_image_id = ? OR logo_image_id = ?`, imageId, imageId)?.n ?? 0;
  if (used > 0) return;
  const img = row<{ type: string; localPath: string | null }>(ctx, `SELECT type, local_path AS localPath FROM images WHERE id = ?`, imageId);
  if (!img || img.type !== 'cover') return;
  run(ctx, `DELETE FROM images WHERE id = ?`, imageId);
  if (img.localPath) {
    try {
      fs.rmSync(img.localPath, { force: true });
    } catch {
      // best effort
    }
  }
}

/**
 * Replace a season/show entry with one entry per episode (the episodes it plays, in order),
 * at the same place, so they can be reordered or interleaved with other shows.
 */
export function splitEntry(ctx: PlCtx, userId: number, playlistId: number, entryId: number): PlaylistDetail {
  const p = getOwned(ctx, userId, playlistId);
  const exp = expand(ctx, userId, [playlistId]);
  const list = exp.entries.get(playlistId) ?? [];
  const target = list.find((e) => e.id === entryId);
  if (!target) throw new HttpError(404, 'not_found', 'Entry not found');
  if (target.kind !== 'season' && target.kind !== 'show') throw new HttpError(400, 'not_a_group', 'Only seasons and shows can be split into episodes');
  const now = nowIso();
  ctx.db.$client.transaction(() => {
    const created: number[] = [];
    for (const epId of target.leafIds) {
      const r = run(ctx, `INSERT INTO playlist_entries (playlist_id, item_id, position, collapsed, added_at) VALUES (?, ?, 0, 0, ?)`, playlistId, epId, now);
      created.push(Number(r.lastInsertRowid));
    }
    run(ctx, `DELETE FROM playlist_entries WHERE id = ? AND playlist_id = ?`, entryId, playlistId);
    const order = list.flatMap((e) => (e.id === entryId ? created : [e.id]));
    order.forEach((id, i) => run(ctx, `UPDATE playlist_entries SET position = ? WHERE id = ?`, i + 1, id));
    if (p.resumeEntryId === entryId) {
      const i = p.resumeItemId !== null ? target.leafIds.indexOf(p.resumeItemId) : -1;
      run(ctx, `UPDATE playlists SET resume_entry_id = ? WHERE id = ?`, i >= 0 ? created[i]! : null, playlistId);
    }
  })();
  touch(ctx, userId, playlistId);
  return getPlaylist(ctx, userId, playlistId);
}
