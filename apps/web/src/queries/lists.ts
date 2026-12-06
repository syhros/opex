import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ItemSummary, PlaylistDetail, PlaylistQueue, PlaylistSummary, RecentSearch, TmdbArtwork, WatchlistEntry } from '@opex/shared';
import { api, asArray } from '@/lib/api';
import { patchServerItems } from '@/lib/cachePatch';
import { currentScope } from '@/lib/serverScope';
import { qk } from '@/lib/queryKeys';
import { applyEntryOrder } from '@/lib/reorder';

// ── Watchlist ────────────────────────────────────────────────────────────

export function useWatchlist(filter: string, sort: string) {
  return useQuery({
    queryKey: qk.watchlist(filter, sort),
    queryFn: async () => asArray<WatchlistEntry>(await api.get<unknown>('/api/watchlist', { query: { filter, sort } })),
  });
}

/** Your watchlist entry for a title: this server's, or a friend's title kept here (`server`). */
function watchlistPath(itemId: number, server: number | null): string {
  return server === null ? `/api/watchlist/${itemId}` : `/api/watchlist/remote/${server}/${itemId}`;
}

/** Toggle watchlist with an optimistic patch of every cached copy of the item. */
export function useToggleWatchlist() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ itemId, add, server = currentScope() }: { itemId: number; add: boolean; server?: number | null }) =>
      add ? api.put<unknown>(watchlistPath(itemId, server), undefined, { scope: null }) : api.del<unknown>(watchlistPath(itemId, server), { scope: null }),
    onMutate: ({ itemId, add, server = currentScope() }) => {
      patchServerItems(qc, server, [itemId], (i) => ({ ...i, inWatchlist: add }));
    },
    onError: (_e, { itemId, add, server = currentScope() }) => {
      patchServerItems(qc, server, [itemId], (i) => ({ ...i, inWatchlist: !add }));
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: qk.watchlistAll });
      void qc.invalidateQueries({ queryKey: qk.home });
    },
  });
}

export function useRemoveFromWatchlist() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (items: ItemSummary[]) => {
      await Promise.all(items.map((i) => api.del<unknown>(watchlistPath(i.id, i.remote?.serverId ?? null), { scope: null })));
    },
    onMutate: (items) => {
      for (const i of items) patchServerItems(qc, i.remote?.serverId ?? null, [i.id], (x) => ({ ...x, inWatchlist: false }));
      const key = (i: ItemSummary) => `${i.remote?.serverId ?? ''}:${i.id}`;
      const set = new Set(items.map(key));
      qc.setQueriesData<WatchlistEntry[]>({ queryKey: qk.watchlistAll }, (prev) => prev?.filter((e) => !set.has(key(e.item))));
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: qk.watchlistAll });
      void qc.invalidateQueries({ queryKey: qk.home });
    },
  });
}

// ── Playlists ────────────────────────────────────────────────────────────

export function usePlaylists() {
  return useQuery({
    queryKey: qk.playlists,
    queryFn: async () => asArray<PlaylistSummary>(await api.get<unknown>('/api/playlists')),
  });
}

export function usePlaylist(id: number) {
  return useQuery({
    queryKey: qk.playlist(id),
    queryFn: () => api.get<PlaylistDetail>(`/api/playlists/${id}`),
    enabled: id > 0,
  });
}

export function usePlaylistQueue(id: number | null) {
  return useQuery({
    queryKey: qk.playlistQueue(id ?? 0),
    queryFn: () => api.get<PlaylistQueue>(`/api/playlists/${id}/queue`),
    enabled: !!id && id > 0,
    staleTime: 5 * 60_000,
  });
}

function invalidatePlaylist(qc: ReturnType<typeof useQueryClient>, id?: number) {
  void qc.invalidateQueries({ queryKey: qk.playlists });
  void qc.invalidateQueries({ queryKey: qk.home });
  if (id) {
    void qc.invalidateQueries({ queryKey: qk.playlist(id) });
    void qc.invalidateQueries({ queryKey: qk.playlistQueue(id) });
  }
}

export function useCreatePlaylist() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { name: string; description?: string | null }) => api.post<PlaylistSummary>('/api/playlists', body),
    onSuccess: () => invalidatePlaylist(qc),
  });
}

export function useUpdatePlaylist(id: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { name?: string; description?: string | null }) => api.patch<unknown>(`/api/playlists/${id}`, body),
    onMutate: (body) => {
      qc.setQueryData<PlaylistDetail>(qk.playlist(id), (prev) => (prev ? { ...prev, ...body } as PlaylistDetail : prev));
    },
    onSettled: () => invalidatePlaylist(qc, id),
  });
}

export function useDeletePlaylist() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.del<unknown>(`/api/playlists/${id}`),
    onSuccess: (_d, id) => {
      qc.removeQueries({ queryKey: qk.playlist(id) });
      invalidatePlaylist(qc);
    },
  });
}

export function useAddToPlaylist() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ playlistId, itemIds, collapsed }: { playlistId: number; itemIds: number[]; collapsed?: boolean }) =>
      api.post<unknown>(`/api/playlists/${playlistId}/entries`, { itemIds, collapsed }),
    onSuccess: (_d, v) => invalidatePlaylist(qc, v.playlistId),
  });
}

export function useReorderPlaylist(id: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (entryIds: number[]) => api.post<unknown>(`/api/playlists/${id}/entries/reorder`, { entryIds }),
    onMutate: async (entryIds) => {
      await qc.cancelQueries({ queryKey: qk.playlist(id) });
      const prev = qc.getQueryData<PlaylistDetail>(qk.playlist(id));
      if (prev) qc.setQueryData(qk.playlist(id), applyEntryOrder(prev, entryIds));
      return { prev };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(qk.playlist(id), ctx.prev);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: qk.playlistQueue(id) });
    },
  });
}

export function useRemoveEntries(id: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (entryIds: number[]) => api.post<unknown>(`/api/playlists/${id}/entries/remove`, { entryIds }),
    onMutate: (entryIds) => {
      const set = new Set(entryIds);
      qc.setQueryData<PlaylistDetail>(qk.playlist(id), (prev) =>
        prev ? { ...prev, entries: prev.entries.filter((e) => !set.has(e.id)), itemCount: Math.max(0, prev.itemCount - set.size) } : prev,
      );
    },
    onSettled: () => invalidatePlaylist(qc, id),
  });
}

export function usePatchEntry(id: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ entryId, collapsed }: { entryId: number; collapsed: boolean }) =>
      api.patch<unknown>(`/api/playlists/${id}/entries/${entryId}`, { collapsed }),
    onMutate: ({ entryId, collapsed }) => {
      qc.setQueryData<PlaylistDetail>(qk.playlist(id), (prev) =>
        prev ? { ...prev, entries: prev.entries.map((e) => (e.id === entryId ? { ...e, collapsed } : e)) } : prev,
      );
    },
    onSettled: () => invalidatePlaylist(qc, id),
  });
}

export function useUploadCover(id: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (file: File) => {
      const fd = new FormData();
      fd.append('file', file);
      return api.post<unknown>(`/api/playlists/${id}/cover`, fd);
    },
    onSuccess: () => invalidatePlaylist(qc, id),
  });
}

export function putPlaylistResume(playlistId: number, entryId: number, itemId: number) {
  return api.put<unknown>(`/api/playlists/${playlistId}/resume`, { entryId, itemId });
}

// ── Recent searches ──────────────────────────────────────────────────────

export function useRecentSearches() {
  return useQuery({
    queryKey: qk.searchRecent,
    queryFn: async () => {
      const list = asArray<RecentSearch | string>(await api.get<unknown>('/api/search/recent'));
      return list.map((r) => (typeof r === 'string' ? r : r.query)).filter(Boolean);
    },
    staleTime: 60_000,
  });
}

export function useRecordSearch() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (query: string) => api.post<unknown>('/api/search/recent', { query }),
    onMutate: (query) => {
      qc.setQueryData<string[]>(qk.searchRecent, (prev) => [query, ...(prev ?? []).filter((q) => q !== query)].slice(0, 12));
    },
  });
}

export function useClearRecentSearches() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (query?: string) => api.del<unknown>('/api/search/recent', { query: { query } }),
    onMutate: (query) => {
      qc.setQueryData<string[]>(qk.searchRecent, (prev) => (query ? (prev ?? []).filter((q) => q !== query) : []));
    },
  });
}

export type { ItemSummary };

/** Season/show entry → one entry per episode, in place. */
export function useSplitEntry(id: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (entryId: number) => api.post<PlaylistDetail>(`/api/playlists/${id}/entries/${entryId}/split`),
    onSuccess: (detail) => qc.setQueryData(qk.playlist(id), detail),
    onSettled: () => invalidatePlaylist(qc, id),
  });
}

/** Mark whole entries and/or single episodes watched (or not) in this playlist only. */
export function useSetPlaylistWatched(id: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { entryIds?: number[]; itemIds?: number[]; watched: boolean }) =>
      api.post<PlaylistDetail>(`/api/playlists/${id}/watched`, { entryIds: input.entryIds ?? [], itemIds: input.itemIds ?? [], watched: input.watched }),
    onSuccess: (detail) => qc.setQueryData(qk.playlist(id), detail),
    onSettled: () => invalidatePlaylist(qc, id),
  });
}

/** Upload a logo (PNG with transparency works best). */
export function useUploadPlaylistLogo(id: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (file: File) => {
      const fd = new FormData();
      fd.append('file', file);
      return api.post<PlaylistDetail>(`/api/playlists/${id}/logo`, fd);
    },
    onSettled: () => invalidatePlaylist(qc, id),
  });
}

/** Remove the custom background ('hero') or logo. */
export function useClearPlaylistArt(id: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (slot: 'hero' | 'logo') => api.del<PlaylistDetail>(`/api/playlists/${id}/${slot === 'hero' ? 'cover' : 'logo'}`),
    onSettled: () => invalidatePlaylist(qc, id),
  });
}

/** Use a TMDB backdrop/logo (from any film or show) as the background or logo. */
export function useSetPlaylistArt(id: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { slot: 'hero' | 'logo'; tmdbPath: string }) => api.put<PlaylistDetail>(`/api/playlists/${id}/art`, input),
    onSettled: () => invalidatePlaylist(qc, id),
  });
}

/** Backdrops and logos of a TMDB title. */
export function useTmdbArtwork(kind: 'movie' | 'show' | null, tmdbId: number | null) {
  return useQuery({
    queryKey: ['discover', 'artwork', kind, tmdbId],
    queryFn: () => api.get<TmdbArtwork>(`/api/discover/artwork/${kind}/${tmdbId}`),
    enabled: !!kind && !!tmdbId,
    staleTime: 10 * 60_000,
  });
}
