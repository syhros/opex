/**
 * Is this the same film or show? Used to show a title that is on several servers (yours and
 * friends') once.
 *
 * TMDB ids decide when both copies have one and they agree. Otherwise the names are compared
 * loosely (case, accents, punctuation, a leading "The" and "&" vs "and" don't matter) along with
 * the year, a year apart allowed: a friend's copy that never matched on TMDB, or that matched
 * an older release date, still finds yours. Two different TMDB ids only count as the same title
 * when the name and the year are exactly the same, which is a wrong match on one side.
 */
import type { ItemSummary } from '@opex/shared';

export type TitleLike = Pick<ItemSummary, 'kind' | 'title' | 'sortTitle' | 'year'> & { tmdbId?: number | null };

export function normTitle(t: string): string {
  return t
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/^\s*(the|a|an)\s+/, '')
    .replace(/[^a-z0-9]+/g, '');
}

const names = (t: TitleLike) => [...new Set([normTitle(t.title), normTitle(t.sortTitle ?? t.title)].filter(Boolean))];

export function sameTitle(a: TitleLike, b: TitleLike): boolean {
  if (a.kind !== b.kind) return false;
  if (a.tmdbId && b.tmdbId && a.tmdbId === b.tmdbId) return true;
  const nb = names(b);
  if (!names(a).some((n) => nb.includes(n))) return false;
  if (a.tmdbId && b.tmdbId) return a.year != null && a.year === b.year;
  if (a.year == null || b.year == null) return true;
  return Math.abs(a.year - b.year) <= 1;
}

/** Titles looked up by TMDB id and by name, for finding the copy of one already seen. */
export class TitleIndex<T extends TitleLike> {
  private byTmdb = new Map<string, T>();
  private byName = new Map<string, T[]>();

  constructor(items: Iterable<T> = []) {
    for (const i of items) this.add(i);
  }

  add(item: T): void {
    if (item.tmdbId) {
      const k = `${item.kind}:${item.tmdbId}`;
      if (!this.byTmdb.has(k)) this.byTmdb.set(k, item);
    }
    for (const n of names(item)) {
      const list = this.byName.get(n);
      if (list) list.push(item);
      else this.byName.set(n, [item]);
    }
  }

  find(item: TitleLike): T | undefined {
    if (item.tmdbId) {
      const hit = this.byTmdb.get(`${item.kind}:${item.tmdbId}`);
      if (hit) return hit;
    }
    for (const n of names(item)) {
      const hit = this.byName.get(n)?.find((c) => sameTitle(c, item));
      if (hit) return hit;
    }
    return undefined;
  }
}
