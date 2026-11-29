/**
 * Watch state: progress reports, watched toggles, Continue Watching / On Deck and
 * Up Next. Every function is scoped to a user id.
 */
import type { ItemSummary, ProgressInput, UserItemState } from '@opex/shared';
import { HttpError } from '../auth/auth';
import type { Ctx } from '../context';
import { loadItemSummaries, nextEpisodeId } from '../dto/items';
import {
  IN_IDS,
  idsJson,
  isInProgress,
  loadBestFiles,
  loadShowEpisodes,
  loadState,
  loadStates,
  nowIso,
  row,
  rows,
  run,
} from '../dto/queries';

type WatchCtx = Pick<Ctx, 'db' | 'settings' | 'events'>;

const ON_DECK_WINDOW_DAYS = 60;

export interface ProgressResult extends UserItemState {
  itemId: number;
  /** True when this report flipped the item to watched. */
  becameWatched: boolean;
}

/**
 * Persist a progress report (upsert user_item_state). Marks the item watched at
 * settings.markWatchedPercent% or when the credits are reached; a stop near the end
 * clears the resume position. Publishes `progress` (+ `continue-changed` when the
 * Continue Watching row may have changed, + `watched` on the watched transition).
 */
export function recordProgress(ctx: WatchCtx, userId: number, input: ProgressInput): ProgressResult {
  const item = row<{ id: number; kind: string; runtimeMin: number | null }>(
    ctx,
    `SELECT id, kind, runtime_min AS runtimeMin FROM items WHERE id = ?`,
    input.itemId,
  );
  if (!item) throw new HttpError(404, 'not_found', 'Item not found');
  if (item.kind !== 'movie' && item.kind !== 'episode') {
    throw new HttpError(400, 'bad_kind', 'Progress can only be reported for films and episodes');
  }
  const threshold = ctx.settings.get().markWatchedPercent;
  const prev = loadState(ctx, userId, item.id);
  let durationS = input.durationS;
  if (!(durationS > 0)) {
    durationS =
      prev?.durationS ||
      loadBestFiles(ctx, [item.id]).get(item.id)?.durationS ||
      (item.runtimeMin ? item.runtimeMin * 60 : 0);
  }
  const positionIn = durationS > 0 ? Math.min(input.positionS, durationS) : input.positionS;
  const reached = input.creditsReached === true || (durationS > 0 && (positionIn / durationS) * 100 >= threshold);
  const prevInProgress = isInProgress(prev, threshold);
  // A first finish, or finishing a re-watch of something already watched.
  const becameWatched = reached && (!prev?.watched || prevInProgress);
  const watched = (prev?.watched ?? false) || reached;
  const positionS = reached && input.state === 'stopped' ? 0 : positionIn;
  const now = nowIso();

  run(
    ctx,
    `INSERT INTO user_item_state (user_id, item_id, position_s, duration_s, watched, watched_at, play_count,
                                  last_played_at, hidden_from_continue, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
     ON CONFLICT (user_id, item_id) DO UPDATE SET
       position_s = excluded.position_s, duration_s = excluded.duration_s, watched = excluded.watched,
       watched_at = excluded.watched_at, play_count = excluded.play_count, last_played_at = excluded.last_played_at,
       hidden_from_continue = 0, updated_at = excluded.updated_at`,
    userId,
    item.id,
    positionS,
    durationS,
    watched ? 1 : 0,
    becameWatched ? now : (prev?.watchedAt ?? null),
    (prev?.playCount ?? 0) + (becameWatched ? 1 : 0),
    now,
    now,
  );

  ctx.events.publish(userId, {
    type: 'progress',
    itemId: item.id,
    positionS,
    durationS,
    watched,
    state: input.state,
    deviceId: input.deviceId ?? null,
  });
  const nowInProgress = isInProgress({ positionS, durationS }, threshold);
  const membershipChanged = nowInProgress !== (prevInProgress && !prev?.hidden);
  if (input.state !== 'playing' || becameWatched || membershipChanged) {
    ctx.events.publish(userId, { type: 'continue-changed' });
  }
  if (becameWatched) ctx.events.publish(userId, { type: 'watched', itemIds: [item.id], watched: true });

  return {
    itemId: item.id,
    positionS,
    durationS,
    progress: durationS > 0 ? Math.min(1, positionS / durationS) : 0,
    watched,
    lastPlayedAt: now,
    becameWatched,
  };
}

/** Leaf items (movies/episodes) a watched toggle applies to. */
function leafIds(ctx: Pick<Ctx, 'db'>, itemId: number): { kind: string; ids: number[] } {
  const it = row<{ id: number; kind: string; showId: number | null; parentId: number | null; seasonNumber: number | null }>(
    ctx,
    `SELECT id, kind, show_id AS showId, parent_id AS parentId, season_number AS seasonNumber FROM items WHERE id = ?`,
    itemId,
  );
  if (!it) throw new HttpError(404, 'not_found', 'Item not found');
  if (it.kind === 'movie' || it.kind === 'episode') return { kind: it.kind, ids: [it.id] };
  if (it.kind === 'show') {
    const eps = loadShowEpisodes(ctx, [it.id]).get(it.id) ?? [];
    return { kind: it.kind, ids: eps.map((e) => e.id) };
  }
  const showId = it.showId ?? it.parentId;
  const eps = showId !== null ? (loadShowEpisodes(ctx, [showId]).get(showId) ?? []) : [];
  return { kind: it.kind, ids: eps.filter((e) => e.seasonNumber === it.seasonNumber).map((e) => e.id) };
}

/**
 * Manually mark an item watched/unwatched. Shows and seasons recurse into their
 * episodes. Clears resume positions. Publishes `watched` + `continue-changed`.
 */
export function setWatched(ctx: WatchCtx, userId: number, itemId: number, watched: boolean): { itemIds: number[]; watched: boolean } {
  const { ids } = leafIds(ctx, itemId);
  const now = nowIso();
  ctx.db.$client.transaction(() => {
    if (watched) {
      run(
        ctx,
        `INSERT INTO user_item_state (user_id, item_id, position_s, duration_s, watched, watched_at, play_count, updated_at)
         SELECT ?, value, 0, 0, 1, ?, 1, ? FROM json_each(?) WHERE true
         ON CONFLICT (user_id, item_id) DO UPDATE SET
           play_count = CASE WHEN user_item_state.watched = 1 AND user_item_state.position_s = 0
                             THEN user_item_state.play_count ELSE user_item_state.play_count + 1 END,
           watched_at = CASE WHEN user_item_state.watched = 1 AND user_item_state.position_s = 0
                             THEN COALESCE(user_item_state.watched_at, excluded.watched_at) ELSE excluded.watched_at END,
           watched = 1, position_s = 0, updated_at = excluded.updated_at`,
        userId,
        now,
        now,
        idsJson(ids),
      );
    } else {
      run(
        ctx,
        `UPDATE user_item_state SET watched = 0, watched_at = NULL, position_s = 0, updated_at = ?
          WHERE user_id = ? AND item_id IN ${IN_IDS}`,
        now,
        userId,
        idsJson(ids),
      );
    }
  })();
  const all = ids.includes(itemId) ? ids : [itemId, ...ids];
  ctx.events.publish(userId, { type: 'watched', itemIds: all, watched });
  ctx.events.publish(userId, { type: 'continue-changed' });
  return { itemIds: all, watched };
}

/** Hide an item from Continue Watching until its next progress report. */
export function hideFromContinue(ctx: WatchCtx, userId: number, itemId: number): void {
  const it = row<{ id: number }>(ctx, `SELECT id FROM items WHERE id = ?`, itemId);
  if (!it) throw new HttpError(404, 'not_found', 'Item not found');
  run(
    ctx,
    `INSERT INTO user_item_state (user_id, item_id, hidden_from_continue, updated_at) VALUES (?, ?, 1, ?)
     ON CONFLICT (user_id, item_id) DO UPDATE SET hidden_from_continue = 1, updated_at = excluded.updated_at`,
    userId,
    itemId,
    nowIso(),
  );
  ctx.events.publish(userId, { type: 'continue-changed' });
}

/**
 * Continue Watching: in-progress films/episodes (not hidden), plus On Deck — for
 * shows with watch activity in the last 60 days and no episode in progress, the next
 * unwatched episode after the last watched one. Ordered by last activity, newest first.
 */
export function getContinueWatching(ctx: WatchCtx, userId: number, limit = 40): ItemSummary[] {
  const threshold = ctx.settings.get().markWatchedPercent;
  const entries: { id: number; at: string }[] = [];

  const progressRows = rows<{
    itemId: number;
    kind: string;
    showId: number | null;
    positionS: number;
    durationS: number;
    hidden: number;
    lastPlayedAt: string | null;
    updatedAt: string;
  }>(
    ctx,
    `SELECT s.item_id AS itemId, i.kind, i.show_id AS showId, s.position_s AS positionS, s.duration_s AS durationS,
            s.hidden_from_continue AS hidden, s.last_played_at AS lastPlayedAt, s.updated_at AS updatedAt
       FROM user_item_state s JOIN items i ON i.id = s.item_id
      WHERE s.user_id = ? AND s.position_s > 0 AND s.watched = 0 AND i.kind IN ('movie', 'episode')`,
    userId,
  );
  // A watched title part-way through a rewatch isn't listed: playback starts it from the
  // beginning (resumePositionFor), and its card shows it as watched.
  const showsInProgress = new Set<number>();
  for (const r of progressRows) {
    if (!isInProgress(r, threshold)) continue;
    if (r.kind === 'episode' && r.showId !== null) showsInProgress.add(r.showId);
    if (r.hidden === 1) continue;
    entries.push({ id: r.itemId, at: r.lastPlayedAt ?? r.updatedAt });
  }

  // On Deck.
  const cutoff = new Date(Date.now() - ON_DECK_WINDOW_DAYS * 86400_000).toISOString();
  const active = rows<{ showId: number; at: string }>(
    ctx,
    `SELECT i.show_id AS showId,
            MAX(MAX(COALESCE(s.last_played_at, ''), COALESCE(s.watched_at, ''))) AS at
       FROM user_item_state s JOIN items i ON i.id = s.item_id
      WHERE s.user_id = ? AND i.kind = 'episode' AND i.show_id IS NOT NULL AND (s.watched = 1 OR s.position_s > 0)
      GROUP BY i.show_id
     HAVING at >= ?`,
    userId,
    cutoff,
  ).filter((r) => !showsInProgress.has(r.showId));
  if (active.length) {
    const episodes = loadShowEpisodes(
      ctx,
      active.map((a) => a.showId),
    );
    const allIds = [...episodes.values()].flat().map((e) => e.id);
    const states = loadStates(ctx, userId, allIds);
    for (const a of active) {
      const list = (episodes.get(a.showId) ?? []).filter((e) => e.seasonNumber !== 0);
      let last = -1;
      list.forEach((e, i) => {
        if (states.get(e.id)?.watched) last = i;
      });
      if (last < 0) continue;
      const next = list.slice(last + 1).find((e) => e.available && !states.get(e.id)?.watched);
      if (!next || states.get(next.id)?.hidden) continue;
      entries.push({ id: next.id, at: a.at });
    }
  }

  entries.sort((a, b) => b.at.localeCompare(a.at));
  const ids = [...new Set(entries.map((e) => e.id))].slice(0, limit);
  const m = loadItemSummaries(ctx, userId, ids);
  return ids.map((id) => m.get(id)).filter((x): x is ItemSummary => !!x);
}

/** Up Next for the player: the next episode, or null for films / the end of a show. */
export function getUpNext(ctx: WatchCtx, userId: number, itemId: number): ItemSummary | null {
  const it = row<{ kind: string }>(ctx, `SELECT kind FROM items WHERE id = ?`, itemId);
  if (!it) throw new HttpError(404, 'not_found', 'Item not found');
  if (it.kind !== 'episode') return null;
  const next = nextEpisodeId(ctx, itemId);
  return next !== null ? (loadItemSummaries(ctx, userId, [next]).get(next) ?? null) : null;
}

/**
 * Where a new playback session starts when the client gives no explicit position: the
 * saved position, unless the title was finished (watched, or past the watched mark) or
 * barely started.
 */
export function resumePositionFor(
  state: { positionS: number; durationS: number | null; watched: boolean } | undefined,
  durationS: number,
  markWatchedPercent: number,
): number {
  if (!state || state.watched) return 0;
  const pos = state.positionS;
  if (!(pos >= 5)) return 0;
  const total = durationS > 0 ? durationS : (state.durationS ?? 0);
  if (total > 0 && (pos / total) * 100 >= markWatchedPercent) return 0;
  return total > 0 ? Math.min(pos, total) : pos;
}
