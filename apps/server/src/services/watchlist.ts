import type { ItemSummary, WatchlistEntry } from '@opex/shared';
import { HttpError } from '../auth/auth';
import type { Ctx } from '../context';
import { loadItemSummaries } from '../dto/items';
import { nowIso, row, rows, run } from '../dto/queries';
import { viewerOf } from '../access/viewer';
import { remoteWatchlistItems } from './remoteWatchlist';

type WlCtx = Pick<Ctx, 'db' | 'settings' | 'events'>;

export type WatchlistFilter = 'all' | 'films' | 'tv' | 'notstarted' | 'inprogress';
export type WatchlistSort = 'added' | 'title' | 'release';

/** Film watched, or show with every episode watched. */
export function isFinished(s: ItemSummary): boolean {
  if (s.kind === 'show') return (s.episodeCount ?? 0) > 0 && s.unwatchedCount === 0;
  return s.state?.watched === true;
}

function isStarted(s: ItemSummary): boolean {
  if (s.kind === 'show') return s.state !== null;
  return s.state !== null && (s.state.watched || s.state.positionS > 0);
}

export function getWatchlist(ctx: WlCtx, userId: number, filter: WatchlistFilter = 'all', sort: WatchlistSort = 'added'): WatchlistEntry[] {
  adoptWantedTitles(ctx, { userId });
  const list = rows<{ itemId: number; addedAt: string }>(
    ctx,
    `SELECT item_id AS itemId, added_at AS addedAt FROM watchlist WHERE user_id = ?`,
    userId,
  );
  const visible = viewerOf(ctx, userId).visible(list.map((r) => r.itemId));
  const summaries = loadItemSummaries(ctx, userId, list.filter((r) => visible.has(r.itemId)).map((r) => r.itemId));
  let entries: WatchlistEntry[] = [];
  for (const r of list) {
    const item = summaries.get(r.itemId);
    if (item) entries.push({ item, addedAt: r.addedAt, finished: isFinished(item) });
  }
  // Friends' titles, from the copy of their card kept here (see remoteWatchlist.ts).
  for (const r of remoteWatchlistItems(ctx, userId)) entries.push({ ...r, finished: isFinished(r.item) });
  entries = entries.filter((e) => {
    switch (filter) {
      case 'films':
        return e.item.kind === 'movie';
      case 'tv':
        return e.item.kind === 'show';
      case 'notstarted':
        return !e.finished && !isStarted(e.item);
      case 'inprogress':
        return !e.finished && isStarted(e.item);
      default:
        return true;
    }
  });
  const cmp = (a: WatchlistEntry, b: WatchlistEntry): number => {
    if (sort === 'title') return a.item.sortTitle.localeCompare(b.item.sortTitle, undefined, { sensitivity: 'base' });
    if (sort === 'release') {
      const ra = a.item.airDate ?? (a.item.year ? String(a.item.year) : '');
      const rb = b.item.airDate ?? (b.item.year ? String(b.item.year) : '');
      return rb.localeCompare(ra);
    }
    return b.addedAt.localeCompare(a.addedAt);
  };
  // Finished items are flagged and sorted to the end.
  return entries.sort(
    (a, b) => Number(a.finished) - Number(b.finished) || cmp(a, b) || (a.item.remote?.serverId ?? 0) - (b.item.remote?.serverId ?? 0) || a.item.id - b.item.id,
  );
}

function assertWatchlistable(ctx: Pick<Ctx, 'db'>, itemId: number): void {
  const it = row<{ kind: string }>(ctx, `SELECT kind FROM items WHERE id = ?`, itemId);
  if (!it) throw new HttpError(404, 'not_found', 'Item not found');
  if (it.kind !== 'movie' && it.kind !== 'show') {
    throw new HttpError(400, 'bad_kind', 'Only films and shows can be added to the watchlist');
  }
}

export function addToWatchlist(ctx: WlCtx, userId: number, itemId: number): void {
  assertWatchlistable(ctx, itemId);
  run(ctx, `INSERT INTO watchlist (user_id, item_id, added_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`, userId, itemId, nowIso());
  ctx.events.publish(userId, { type: 'watchlist-changed', itemId, inWatchlist: true });
}

export function removeFromWatchlist(ctx: WlCtx, userId: number, itemId: number): void {
  assertWatchlistable(ctx, itemId);
  run(ctx, `DELETE FROM watchlist WHERE user_id = ? AND item_id = ?`, userId, itemId);
  // The title may also be on the list from before it was in a library: that goes too.
  run(
    ctx,
    `DELETE FROM wanted WHERE user_id = ? AND EXISTS (
       SELECT 1 FROM items i WHERE i.id = ? AND i.kind = wanted.kind AND i.tmdb_id = wanted.tmdb_id)`,
    userId,
    itemId,
  );
  ctx.events.publish(userId, { type: 'watchlist-changed', itemId, inWatchlist: false });
}

/**
 * Titles put on the watchlist before they were in a library (the `wanted` list, by TMDB id)
 * that have now arrived — downloaded, or added by a scan: put the library film / show on the
 * watchlist, keeping when it was added. The wanted entry stays as a fallback, so the title
 * isn't lost if the library copy goes away again. Returns how many entries were added.
 */
export function adoptWantedTitles(ctx: WlCtx, opts: { userId?: number; itemIds?: number[] } = {}): number {
  const where: string[] = [];
  const args: unknown[] = [];
  if (opts.userId !== undefined) {
    where.push('w.user_id = ?');
    args.push(opts.userId);
  }
  if (opts.itemIds) {
    if (!opts.itemIds.length) return 0;
    where.push(`i.id IN (${opts.itemIds.map(() => '?').join(',')})`);
    args.push(...opts.itemIds);
  }
  const found = rows<{ userId: number; itemId: number; addedAt: string }>(
    ctx,
    `SELECT w.user_id AS userId, i.id AS itemId, w.added_at AS addedAt
       FROM wanted w
       JOIN items i ON i.kind = w.kind AND i.tmdb_id = w.tmdb_id
      WHERE NOT EXISTS (SELECT 1 FROM watchlist l WHERE l.user_id = w.user_id AND l.item_id = i.id)
        ${where.length ? `AND ${where.join(' AND ')}` : ''}`,
    ...args,
  );
  // A title the user took off the watchlist while it was in the library stays off: removing
  // it deletes the wanted entry too, so it can't be found here.
  for (const f of found) {
    run(ctx, `INSERT INTO watchlist (user_id, item_id, added_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`, f.userId, f.itemId, f.addedAt);
    ctx.events.publish(f.userId, { type: 'watchlist-changed', itemId: f.itemId, inWatchlist: true });
  }
  return found.length;
}
