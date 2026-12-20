import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData, type QueryClient } from '@tanstack/react-query';
import type {
  ArtworkOption,
  HomeResponse,
  ItemDetail,
  ItemSummary,
  SeasonSummary,
  Library,
  LibraryItemsQuery,
  LibraryItemsResponse,
  MatchCandidate,
  PersonDetail,
  ProgressInput,
  SearchResponse,
} from '@opex/shared';
import { api, asArray } from '@/lib/api';
import { patchServerItems, restoreQueries, updateQueries, watchedPatch, withState } from '@/lib/cachePatch';
import { currentScope } from '@/lib/serverScope';
import { usePrefs } from '@/queries/auth';
import { getDeviceId } from '@/lib/device';
import { qk } from '@/lib/queryKeys';

// ── Reads ────────────────────────────────────────────────────────────────

/** Home. With joined libraries (on your own Home), friends' titles are mixed into its rows. */
export function useHome() {
  const joined = usePrefs().joinedLibraries && currentScope() === null;
  return useQuery({ queryKey: [...qk.home, joined ? 'joined' : 'own'], queryFn: () => api.get<HomeResponse>('/api/home', joined ? { query: { joined: 1 } } : {}) });
}

/** Which server a title is on: a friend's (joined lists, their pages) or null for this one. */
export function itemServer(item: Pick<ItemSummary, 'remote'>): number | null {
  return item.remote?.serverId ?? currentScope();
}

export function useContinue() {
  return useQuery({
    queryKey: qk.continue,
    queryFn: async () => asArray<ItemSummary>(await api.get<unknown>('/api/continue')),
  });
}

export function useItem(id: number) {
  return useQuery({
    queryKey: qk.item(id),
    queryFn: () => api.get<ItemDetail>(`/api/items/${id}`),
    enabled: Number.isFinite(id) && id > 0,
  });
}

/** Library titles like this one (shared genres). */
export function useSimilar(id: number, enabled = true) {
  return useQuery({
    queryKey: ['similar', id] as const,
    queryFn: async () => asArray<ItemSummary>(await api.get<unknown>(`/api/items/${id}/similar`)),
    enabled: enabled && id > 0,
    staleTime: 10 * 60_000,
  });
}

/** Seasons of a show (for pickers that only have a summary). */
export function useSeasons(showId: number) {
  return useQuery({
    queryKey: ['seasons', showId] as const,
    queryFn: async () => asArray<SeasonSummary>(await api.get<unknown>(`/api/items/${showId}/seasons`)),
    enabled: showId > 0,
  });
}

export function useEpisodes(showId: number, season: number | null) {
  return useQuery({
    queryKey: qk.episodes(showId, season ?? -1),
    queryFn: async () =>
      asArray<ItemSummary>(await api.get<unknown>(`/api/items/${showId}/episodes`, { query: { season: season ?? undefined } })),
    enabled: showId > 0 && season != null,
  });
}

export function usePerson(id: number) {
  return useQuery({ queryKey: qk.person(id), queryFn: () => api.get<PersonDetail>(`/api/people/${id}`) });
}

/** The libraries of the server being browsed, or (local) this server's own wherever you are. */
export function useLibraries(enabled = true, opts: { local?: boolean } = {}) {
  return useQuery({
    queryKey: opts.local ? [...qk.libraries, 'local'] : qk.libraries,
    queryFn: async () => asArray<Library>(await api.get<unknown>('/api/libraries', opts.local ? { scope: null } : {})),
    enabled,
    staleTime: 60_000,
  });
}

export type LibraryParams = Omit<Partial<LibraryItemsQuery>, 'cursor' | 'limit'>;

/** `joined`: this server's titles together with friends' libraries of the same kind. */
const libraryItemsKey = (libraryId: number, params: LibraryParams, joined: boolean) => [...qk.libraryItems(libraryId, params as Record<string, unknown>), joined ? 'joined' : 'own'];
const libraryItemsUrl = (libraryId: number, joined: boolean) => `${joined ? '/api/joined' : '/api'}/libraries/${libraryId}/items`;

/**
 * A–Z jump: load a library's list as far as `index`, in pages of up to 500 titles, onto the same
 * list the grid scrolls through. Jumping to Z in 6,000 titles took 49 requests one after another
 * at the grid's 120 a page; this takes 12.
 */
export async function loadLibraryThrough(qc: QueryClient, libraryId: number, params: LibraryParams, joined: boolean, index: number, pageSize = 120): Promise<void> {
  const key = libraryItemsKey(libraryId, params, joined);
  for (;;) {
    const data = qc.getQueryData<InfiniteData<LibraryItemsResponse, string | null>>(key);
    if (!data) return;
    const loaded = data.pages.reduce((n, p) => n + p.items.length, 0);
    const cursor = data.pages[data.pages.length - 1]?.nextCursor;
    if (loaded > index || !cursor) return;
    // A page the grid is loading meanwhile would land twice.
    await qc.cancelQueries({ queryKey: key });
    const limit = Math.min(500, Math.ceil((index + 1 - loaded) / pageSize + 1) * pageSize);
    const page = await api.get<LibraryItemsResponse>(libraryItemsUrl(libraryId, joined), { query: { ...params, cursor, limit } });
    qc.setQueryData<InfiniteData<LibraryItemsResponse, string | null>>(key, (d) =>
      d && d.pages[d.pages.length - 1]?.nextCursor === cursor ? { pages: [...d.pages, page], pageParams: [...d.pageParams, cursor] } : d,
    );
  }
}

export function useLibraryItems(libraryId: number, params: LibraryParams, pageSize = 120, joined = false) {
  return useInfiniteQuery({
    queryKey: libraryItemsKey(libraryId, params, joined),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      api.get<LibraryItemsResponse>(libraryItemsUrl(libraryId, joined), {
        query: { ...params, cursor: pageParam ?? undefined, limit: pageSize },
        signal,
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: libraryId > 0,
  });
}

export function useSearch(q: string, type: string) {
  return useQuery({
    queryKey: qk.search(q, type),
    queryFn: ({ signal }) => api.get<SearchResponse>('/api/search', { query: { q, type }, signal }),
    enabled: q.trim().length > 0,
    placeholderData: (prev) => prev,
    staleTime: 30_000,
  });
}

// ── Watch state ──────────────────────────────────────────────────────────

export function useSetWatched() {
  const qc = useQueryClient();
  return useMutation({
    // `server`: a friend's title is marked on their server, where its progress lives.
    mutationFn: ({ itemId, watched, server = currentScope() }: { itemId: number; watched: boolean; server?: number | null }) =>
      api.post<unknown>(server === null ? `/api/items/${itemId}/watched` : `/api/remote/${server}/items/${itemId}/watched`, { watched }, { scope: null }),
    onMutate: ({ itemId, watched, server = currentScope() }) => {
      patchServerItems(qc, server, [itemId], (i) => withState(i, watchedPatch(watched)));
    },
    onSettled: () => {
      for (const key of [qk.continue, qk.home, ['item'], ['episodes'], ['library-items'], qk.watchlistAll, ['playlist']]) {
        void qc.invalidateQueries({ queryKey: key });
      }
    },
  });
}

export function postProgress(input: Omit<ProgressInput, 'deviceId'>, keepalive = false, server: number | null = currentScope()) {
  return api.post<unknown>(server === null ? '/api/progress' : `/api/remote/${server}/progress`, { ...input, deviceId: getDeviceId() }, { keepalive, scope: null });
}

const sameTitle = (a: ItemSummary, b: ItemSummary) => a.id === b.id && (a.remote?.serverId ?? null) === (b.remote?.serverId ?? null);

/** Remove from Continue Watching (optimistic) — returns the removed item for undo. */
export function useRemoveFromContinue() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (item: ItemSummary) => {
      const server = itemServer(item);
      return api.del<unknown>(server === null ? `/api/continue/${item.id}` : `/api/remote/${server}/continue/${item.id}`, { scope: null });
    },
    onMutate: async (item) => {
      await qc.cancelQueries({ queryKey: qk.continue });
      await qc.cancelQueries({ queryKey: qk.home });
      // This server's Continue Watching and Home (the joined one too), not a friend's own pages.
      const prev = [
        ...updateQueries<ItemSummary[]>(qc, null, qk.continue, (list) => list.filter((i) => !sameTitle(i, item))),
        ...updateQueries<HomeResponse>(qc, null, qk.home, (home) => ({
          ...home,
          rows: home.rows.map((r) => (r.kind === 'continue' ? { ...r, items: r.items.filter((i) => !sameTitle(i, item)) } : r)),
        })),
      ];
      return { prev };
    },
    onError: (_e, _item, ctx) => {
      if (ctx) restoreQueries(ctx.prev);
    },
  });
}

/** Best-effort undo: re-post the old progress so the item re-enters the row, then refetch. */
export async function undoRemoveFromContinue(qc: ReturnType<typeof useQueryClient>, item: ItemSummary) {
  const st = item.state;
  try {
    if (st && st.positionS > 0) {
      await postProgress({ itemId: item.id, positionS: st.positionS, durationS: st.durationS, state: 'paused' }, false, itemServer(item));
    }
  } finally {
    void qc.invalidateQueries({ queryKey: qk.continue });
    void qc.invalidateQueries({ queryKey: qk.home });
  }
}

// ── Metadata admin ───────────────────────────────────────────────────────

export function useRefreshItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (itemId: number) => api.post<unknown>(`/api/items/${itemId}/refresh`),
    onSuccess: (_d, itemId) => void qc.invalidateQueries({ queryKey: qk.item(itemId) }),
  });
}

export function useMatchSearch(itemId: number, q: string, year: string, enabled: boolean) {
  return useQuery({
    queryKey: qk.matchSearch(itemId, q, year),
    queryFn: async () =>
      asArray<MatchCandidate>(await api.get<unknown>(`/api/items/${itemId}/match/search`, { query: { q, year } })),
    enabled: enabled && q.trim().length > 0,
  });
}

export function useApplyMatch(itemId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { tmdbId: number; lock: boolean }) => api.post<unknown>(`/api/items/${itemId}/match`, body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.item(itemId) });
      void qc.invalidateQueries({ queryKey: qk.attention });
    },
  });
}

export function useArtwork(itemId: number, type: string, enabled: boolean) {
  return useQuery({
    queryKey: qk.artwork(itemId, type),
    queryFn: async () => asArray<ArtworkOption>(await api.get<unknown>(`/api/items/${itemId}/artwork`, { query: { type } })),
    enabled,
  });
}

export function useSelectArtwork(itemId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { type: 'poster' | 'backdrop' | 'logo'; sourcePath: string }) =>
      api.put<unknown>(`/api/items/${itemId}/artwork`, body),
    onSuccess: (_d, v) => {
      void qc.invalidateQueries({ queryKey: qk.artwork(itemId, v.type) });
      void qc.invalidateQueries({ queryKey: qk.item(itemId) });
    },
  });
}

/** Upload an image file as the item's poster, backdrop or logo. */
export function useUploadArtwork(itemId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ type, file }: { type: 'poster' | 'backdrop' | 'logo'; file: File }) => {
      const fd = new FormData();
      fd.append('file', file);
      return api.post<unknown>(`/api/items/${itemId}/artwork/upload?type=${type}`, fd);
    },
    onSuccess: (_d, v) => {
      void qc.invalidateQueries({ queryKey: qk.artwork(itemId, v.type) });
      void qc.invalidateQueries({ queryKey: qk.item(itemId) });
    },
  });
}

export function usePatchItem(itemId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: Record<string, unknown>) => api.patch<unknown>(`/api/items/${itemId}`, body),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.item(itemId) }),
  });
}
