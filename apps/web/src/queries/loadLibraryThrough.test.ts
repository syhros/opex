import { QueryClient, type InfiniteData } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LibraryItemsResponse } from '@opex/shared';
import { qk } from '@/lib/queryKeys';

const calls: { cursor: string; limit: number }[] = [];
const TOTAL = 6000;
vi.mock('@/lib/api', () => ({
  api: {
    get: vi.fn(async (_url: string, opts: { query: { cursor: string; limit: number } }) => {
      const off = Number(opts.query.cursor);
      calls.push({ cursor: opts.query.cursor, limit: opts.query.limit });
      return page(off, opts.query.limit);
    }),
  },
  asArray: (x: unknown) => x,
}));
const { loadLibraryThrough } = await import('./items');

function page(off: number, limit: number): LibraryItemsResponse {
  const n = Math.max(0, Math.min(limit, TOTAL - off));
  return {
    items: Array.from({ length: n }, (_, i) => ({ id: off + i }) as LibraryItemsResponse['items'][number]),
    total: TOTAL,
    nextCursor: off + n < TOTAL ? String(off + n) : null,
    genres: [],
    decades: [],
    letters: {},
  };
}

afterEach(() => void calls.splice(0));

describe('loadLibraryThrough', () => {
  it('loads as far as the letter in pages of up to 500, onto the grid’s own list', async () => {
    const qc = new QueryClient();
    const params = { sort: 'title', order: 'asc' } as const;
    const key = [...qk.libraryItems(1, params), 'own'];
    qc.setQueryData<InfiniteData<LibraryItemsResponse, string | null>>(key, { pages: [page(0, 120)], pageParams: [null] });
    await loadLibraryThrough(qc, 1, params, false, 5770);
    const data = qc.getQueryData<InfiniteData<LibraryItemsResponse, string | null>>(key)!;
    const ids = data.pages.flatMap((p) => p.items.map((i) => i.id));
    expect(ids.length).toBeGreaterThan(5770);
    expect(ids).toEqual(ids.map((_, i) => i)); // in order, nothing twice
    expect(calls.length).toBe(12);
    expect(calls.every((c) => c.limit <= 500)).toBe(true);
    expect(data.pageParams.slice(1)).toEqual(calls.map((c) => c.cursor));
  });

  it('does nothing when the letter is already loaded', async () => {
    const qc = new QueryClient();
    const params = { sort: 'title', order: 'asc' } as const;
    const key = [...qk.libraryItems(1, params), 'own'];
    qc.setQueryData<InfiniteData<LibraryItemsResponse, string | null>>(key, { pages: [page(0, 120)], pageParams: [null] });
    await loadLibraryThrough(qc, 1, params, false, 50);
    expect(calls).toHaveLength(0);
  });
});
