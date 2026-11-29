/**
 * Generic, structurally-shared patching of ItemSummary objects anywhere inside cached query
 * data (home rows, grids, episode lists, playlists, search…). Used by SSE events and by
 * optimistic mutations so every visible copy of an item updates together.
 */
import type { QueryClient } from '@tanstack/react-query';
import type { ItemSummary, UserItemState } from '@opex/shared';

type Updater = (item: ItemSummary) => ItemSummary;

function looksLikeItem(o: Record<string, unknown>): boolean {
  return typeof o.id === 'number' && typeof o.kind === 'string' && 'inWatchlist' in o && 'state' in o;
}

/**
 * Walks plain objects/arrays and applies `update` to every ItemSummary-like object whose id is
 * in `ids`. Returns the same reference when nothing changed (so React Query skips re-renders).
 */
export function patchItemsDeep<T>(data: T, ids: ReadonlySet<number>, update: Updater, depth = 0): T {
  if (data === null || typeof data !== 'object' || depth > 8) return data;
  if (Array.isArray(data)) {
    let changed = false;
    const out = data.map((v) => {
      const n = patchItemsDeep(v, ids, update, depth + 1);
      if (n !== v) changed = true;
      return n;
    });
    return (changed ? out : data) as T;
  }
  const obj = data as Record<string, unknown>;
  let next: Record<string, unknown> = obj;
  // A friend's title (joined libraries) shares id numbers with this server's: leave it alone.
  if (looksLikeItem(obj) && ids.has(obj.id as number) && !obj.remote) {
    next = update(obj as unknown as ItemSummary) as unknown as Record<string, unknown>;
  }
  let changed = next !== obj;
  const out: Record<string, unknown> = changed ? { ...next } : {};
  for (const [k, v] of Object.entries(next)) {
    if (v !== null && typeof v === 'object') {
      const n = patchItemsDeep(v, ids, update, depth + 1);
      if (n !== v) {
        if (!changed) {
          Object.assign(out, next);
          changed = true;
        }
        out[k] = n;
      }
    }
  }
  return (changed ? out : obj) as T;
}

/** Apply an item patch to every query in the cache. Returns whether any copy was found. */
export function patchItemsInCache(qc: QueryClient, ids: number[], update: Updater): boolean {
  const set = new Set(ids);
  let found = false;
  for (const query of qc.getQueryCache().getAll()) {
    const data = query.state.data;
    if (data === undefined) continue;
    const next = patchItemsDeep(data, set, update);
    if (next !== data) {
      found = true;
      qc.setQueryData(query.queryKey, next);
    }
  }
  return found;
}

/** Whether any cached copy of the item exists under queries with this key prefix. */
export function itemInQueries(qc: QueryClient, prefix: readonly unknown[], itemId: number): boolean {
  const set = new Set([itemId]);
  let found = false;
  for (const query of qc.getQueryCache().findAll({ queryKey: prefix })) {
    const data = query.state.data;
    if (data === undefined) continue;
    patchItemsDeep(data, set, (i) => {
      found = true;
      return i;
    });
    if (found) return true;
  }
  return found;
}

export function withState(item: ItemSummary, patch: Partial<UserItemState>): ItemSummary {
  const base: UserItemState = item.state ?? { positionS: 0, durationS: 0, progress: 0, watched: false, lastPlayedAt: null };
  return { ...item, state: { ...base, ...patch } };
}

export function progressPatch(positionS: number, durationS: number, watched: boolean): Partial<UserItemState> {
  const progress = durationS > 0 ? Math.min(1, Math.max(0, positionS / durationS)) : 0;
  return { positionS, durationS, progress, watched, lastPlayedAt: new Date().toISOString() };
}

export function watchedPatch(watched: boolean): Partial<UserItemState> {
  return { watched, positionS: 0, progress: 0 };
}
