/**
 * Generic, structurally-shared patching of ItemSummary objects anywhere inside cached query
 * data (home rows, grids, episode lists, playlists, search…). Used by SSE events and by
 * optimistic mutations so every visible copy of an item updates together.
 */
import type { Query, QueryClient } from '@tanstack/react-query';
import type { ItemSummary, UserItemState } from '@opex/shared';

type Updater = (item: ItemSummary) => ItemSummary;

function looksLikeItem(o: Record<string, unknown>): boolean {
  return typeof o.id === 'number' && typeof o.kind === 'string' && 'inWatchlist' in o && 'state' in o;
}

/**
 * Walks plain objects/arrays and applies `update` to every ItemSummary-like object whose id is
 * in `ids`. Returns the same reference when nothing changed (so React Query skips re-renders).
 */
type Matcher = (item: Record<string, unknown>) => boolean;
/** By default only this server's titles: a friend's (joined libraries) shares id numbers with ours. */
const LOCAL_ONLY: Matcher = (o) => !o.remote;

export function patchItemsDeep<T>(data: T, ids: ReadonlySet<number>, update: Updater, depth = 0, match: Matcher = LOCAL_ONLY): T {
  if (data === null || typeof data !== 'object' || depth > 8) return data;
  if (Array.isArray(data)) {
    let changed = false;
    const out = data.map((v) => {
      const n = patchItemsDeep(v, ids, update, depth + 1, match);
      if (n !== v) changed = true;
      return n;
    });
    return (changed ? out : data) as T;
  }
  const obj = data as Record<string, unknown>;
  let next: Record<string, unknown> = obj;
  if (looksLikeItem(obj) && ids.has(obj.id as number) && match(obj)) {
    next = update(obj as unknown as ItemSummary) as unknown as Record<string, unknown>;
  }
  let changed = next !== obj;
  const out: Record<string, unknown> = changed ? { ...next } : {};
  for (const [k, v] of Object.entries(next)) {
    if (v !== null && typeof v === 'object') {
      const n = patchItemsDeep(v, ids, update, depth + 1, match);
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

/** The server a cached query's data came from (null: this one); its key hash starts with it. */
function queryServer(hash: string): number | null {
  const m = /^\[(null|\d+)[,\]]/.exec(hash);
  return m && m[1] !== 'null' ? Number(m[1]) : null;
}

/**
 * Patch the titles of one server (null: this one) wherever they're cached: in its own pages'
 * queries, and as friends' titles (`remote`) in joined lists and the joined Home.
 */
export function patchServerItems(qc: QueryClient, server: number | null, ids: number[], update: Updater): void {
  const set = new Set(ids);
  for (const query of qc.getQueryCache().getAll()) {
    const data = query.state.data;
    if (data === undefined) continue;
    const pageServer = queryServer(query.queryHash);
    const match: Matcher = (o) => {
      const remote = o.remote as { serverId: number } | null | undefined;
      return remote ? remote.serverId === server : pageServer === server;
    };
    const next = patchItemsDeep(data, set, update, 0, match);
    // On the query itself: setQueryData would hash the key for the page you're on, not the one it came from.
    if (next !== data) query.setData(next);
  }
}

/**
 * Update the cached queries under a key prefix from one server's pages (null: this one's), and
 * return what they held (for an undo with `restoreQueries`).
 */
export function updateQueries<T>(qc: QueryClient, server: number | null, prefix: readonly unknown[], update: (data: T) => T): [Query, unknown][] {
  const before: [Query, unknown][] = [];
  for (const query of qc.getQueryCache().findAll({ queryKey: prefix })) {
    const data = query.state.data as T | undefined;
    if (data === undefined || queryServer(query.queryHash) !== server) continue;
    before.push([query, data]);
    const next = update(data);
    if (next !== data) query.setData(next);
  }
  return before;
}

export function restoreQueries(before: [Query, unknown][]): void {
  for (const [query, data] of before) query.setData(data);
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
      query.setData(next);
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
