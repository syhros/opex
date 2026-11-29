import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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
import { patchItemsInCache, watchedPatch, withState } from '@/lib/cachePatch';
import { getDeviceId } from '@/lib/device';
import { qk } from '@/lib/queryKeys';

// ── Reads ────────────────────────────────────────────────────────────────

export function useHome() {
  return useQuery({ queryKey: qk.home, queryFn: () => api.get<HomeResponse>('/api/home') });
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

export function useLibraries(enabled = true) {
  return useQuery({
    queryKey: qk.libraries,
    queryFn: async () => asArray<Library>(await api.get<unknown>('/api/libraries')),
    enabled,
    staleTime: 60_000,
  });
}

export type LibraryParams = Omit<Partial<LibraryItemsQuery>, 'cursor' | 'limit'>;

/** `joined`: this server's titles together with friends' libraries of the same kind. */
export function useLibraryItems(libraryId: number, params: LibraryParams, pageSize = 120, joined = false) {
  return useInfiniteQuery({
    queryKey: [...qk.libraryItems(libraryId, params as Record<string, unknown>), joined ? 'joined' : 'own'],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      api.get<LibraryItemsResponse>(`${joined ? '/api/joined' : '/api'}/libraries/${libraryId}/items`, {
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
    mutationFn: ({ itemId, watched }: { itemId: number; watched: boolean }) =>
      api.post<unknown>(`/api/items/${itemId}/watched`, { watched }),
    onMutate: ({ itemId, watched }) => {
      patchItemsInCache(qc, [itemId], (i) => withState(i, watchedPatch(watched)));
    },
    onSettled: () => {
      for (const key of [qk.continue, qk.home, ['item'], ['episodes'], ['library-items'], qk.watchlistAll, ['playlist']]) {
        void qc.invalidateQueries({ queryKey: key });
      }
    },
  });
}

export function postProgress(input: Omit<ProgressInput, 'deviceId'>, keepalive = false) {
  return api.post<unknown>('/api/progress', { ...input, deviceId: getDeviceId() }, { keepalive });
}

/** Remove from Continue Watching (optimistic) — returns the removed item for undo. */
export function useRemoveFromContinue() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (item: ItemSummary) => api.del<unknown>(`/api/continue/${item.id}`),
    onMutate: async (item) => {
      await qc.cancelQueries({ queryKey: qk.continue });
      await qc.cancelQueries({ queryKey: qk.home });
      const prevContinue = qc.getQueryData<ItemSummary[]>(qk.continue);
      const prevHome = qc.getQueryData<HomeResponse>(qk.home);
      if (prevContinue) qc.setQueryData<ItemSummary[]>(qk.continue, prevContinue.filter((i) => i.id !== item.id));
      if (prevHome)
        qc.setQueryData<HomeResponse>(qk.home, {
          ...prevHome,
          rows: prevHome.rows.map((r) => (r.kind === 'continue' ? { ...r, items: r.items.filter((i) => i.id !== item.id) } : r)),
        });
      return { prevContinue, prevHome };
    },
    onError: (_e, _item, ctx) => {
      if (ctx?.prevContinue) qc.setQueryData(qk.continue, ctx.prevContinue);
      if (ctx?.prevHome) qc.setQueryData(qk.home, ctx.prevHome);
    },
  });
}

/** Best-effort undo: re-post the old progress so the item re-enters the row, then refetch. */
export async function undoRemoveFromContinue(qc: ReturnType<typeof useQueryClient>, item: ItemSummary) {
  const st = item.state;
  try {
    if (st && st.positionS > 0) {
      await postProgress({ itemId: item.id, positionS: st.positionS, durationS: st.durationS, state: 'paused' });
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
