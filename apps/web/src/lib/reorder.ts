/** Pure helpers for playlist drag-to-reorder and queue maths (unit-tested). */
import type { PlaylistDetail, PlaylistEntryDto } from '@opex/shared';

/** Move `activeId` to the slot of `overId`. Returns the same array if nothing moves. */
export function moveId<T>(ids: readonly T[], activeId: T, overId: T): T[] {
  const from = ids.indexOf(activeId);
  const to = ids.indexOf(overId);
  if (from < 0 || to < 0 || from === to) return ids as T[];
  const next = ids.slice();
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved as T);
  return next;
}

/** Keyboard/arrow moves: shift an id by `delta` positions (clamped). */
export function shiftId<T>(ids: readonly T[], id: T, delta: number): T[] {
  const from = ids.indexOf(id);
  if (from < 0) return ids as T[];
  const to = Math.max(0, Math.min(ids.length - 1, from + delta));
  if (to === from) return ids as T[];
  const target = ids[to] as T;
  return moveId(ids, id, target);
}

/** Re-order a playlist's entries to `entryIds` (optimistic update). Unknown ids are ignored. */
export function applyEntryOrder(detail: PlaylistDetail, entryIds: readonly number[]): PlaylistDetail {
  const byId = new Map(detail.entries.map((e) => [e.id, e]));
  const ordered: PlaylistEntryDto[] = [];
  for (const id of entryIds) {
    const e = byId.get(id);
    if (e) {
      ordered.push(e);
      byId.delete(id);
    }
  }
  // Anything not mentioned keeps its relative order at the end.
  for (const e of detail.entries) if (byId.has(e.id)) ordered.push(e);
  return { ...detail, entries: ordered.map((e, i) => (e.position === i ? e : { ...e, position: i })) };
}

/** Number of queue items an entry expands to (seasons/shows → their episodes). */
export function entryQueueLength(entry: PlaylistEntryDto): number {
  if (entry.item.kind === 'movie' || entry.item.kind === 'episode') return 1;
  return Math.max(1, entry.episodes.length);
}

/** Index into the flattened playback queue where `entryIndex` starts. */
export function queueIndexForEntry(entries: readonly PlaylistEntryDto[], entryIndex: number): number {
  let n = 0;
  for (let i = 0; i < entryIndex && i < entries.length; i++) n += entryQueueLength(entries[i]!);
  return n;
}

/** First playable item of an entry (the season/show's first episode). */
export function entryFirstItemId(entry: PlaylistEntryDto): number {
  if (entry.item.kind === 'movie' || entry.item.kind === 'episode') return entry.item.id;
  return entry.episodes[0]?.id ?? entry.item.id;
}

/** Deterministic shuffle (mulberry32) so a shuffled queue survives reloads via ?shuffle=seed. */
export function seededShuffle<T>(items: readonly T[], seed: number): T[] {
  let a = seed >>> 0 || 1;
  const rand = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}
