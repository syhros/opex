import { QueryClient, hashKey } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import type { ItemSummary } from '@opex/shared';
import { makeItem } from '@/test/fixtures';
import { patchItemsDeep, patchServerItems } from './cachePatch';

const film = (id: number, over: Partial<ItemSummary> = {}) => makeItem({ id, kind: 'movie', title: `Film ${id}`, ...over });
const sam = { serverId: 3, serverName: 'Sam' };

/** Keys hashed the way the app does: the page's server first. */
function client(scope: { current: number | null }) {
  return new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, queryKeyHashFn: (key) => hashKey([scope.current, ...key]) } } });
}

describe('patching a friend’s titles', () => {
  it('leaves friends’ titles alone by default (their ids overlap with ours)', () => {
    const data = [film(1), film(1, { remote: sam })];
    const out = patchItemsDeep(data, new Set([1]), (i) => ({ ...i, inWatchlist: true }));
    expect(out.map((i) => i.inWatchlist)).toEqual([true, false]);
  });

  it('patches a server’s title on its own pages and wherever it sits as a friend’s title, nowhere else', () => {
    const scope = { current: null as number | null };
    const qc = client(scope);
    // This server's pages: a joined grid with our film 1 and Sam's film 1.
    qc.setQueryData(['library-items', 1], [film(1), film(1, { remote: sam })]);
    // Sam's own pages (/s/3/…): their film 1, untagged.
    scope.current = 3;
    qc.setQueryData(['item', 1], film(1));
    scope.current = null;

    patchServerItems(qc, 3, [1], (i) => ({ ...i, inWatchlist: true }));
    const grid = qc.getQueryCache().getAll().find((q) => q.queryKey[0] === 'library-items')!.state.data as ItemSummary[];
    const theirPage = qc.getQueryCache().getAll().find((q) => q.queryKey[0] === 'item')!.state.data as ItemSummary;
    expect(grid.map((i) => i.inWatchlist)).toEqual([false, true]);
    expect(theirPage.inWatchlist).toBe(true);

    patchServerItems(qc, null, [1], (i) => ({ ...i, title: 'Ours' }));
    const grid2 = qc.getQueryCache().getAll().find((q) => q.queryKey[0] === 'library-items')!.state.data as ItemSummary[];
    const theirPage2 = qc.getQueryCache().getAll().find((q) => q.queryKey[0] === 'item')!.state.data as ItemSummary;
    expect(grid2.map((i) => i.title)).toEqual(['Ours', 'Film 1']);
    expect(theirPage2.title).toBe('Film 1');
  });
});
