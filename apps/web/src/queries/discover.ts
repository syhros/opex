import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DiscoverResult, TmdbTitle, WantedEntry, WantedInput } from '@opex/shared';
import { api, asArray } from '@/lib/api';
import { qk } from '@/lib/queryKeys';

/** TMDB search (films + shows), with library and watchlist status. */
export function useDiscover(q: string, enabled: boolean) {
  return useQuery({
    queryKey: qk.discover(q),
    queryFn: async () => asArray<DiscoverResult>(await api.get<unknown>('/api/discover/search', { query: { q } })),
    enabled: enabled && q.length >= 2,
    staleTime: 5 * 60_000,
    retry: false,
  });
}

/** Watchlist entries for TMDB titles that aren't in a library. */
export function useWanted() {
  return useQuery({ queryKey: qk.wanted, queryFn: async () => asArray<WantedEntry>(await api.get<unknown>('/api/wanted')) });
}

export function useToggleWanted() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ add, input }: { add: boolean; input: WantedInput }) =>
      add ? api.put<unknown>('/api/wanted', input) : api.del<unknown>(`/api/wanted/${input.kind}/${input.tmdbId}`),
    onMutate: ({ add, input }) => {
      // The 'discover' key holds search result lists and single-title objects (info pages).
      qc.setQueriesData<DiscoverResult[] | TmdbTitle>({ queryKey: qk.discoverAll }, (data) => {
        if (Array.isArray(data)) return data.map((r) => (r.kind === input.kind && r.tmdbId === input.tmdbId ? { ...r, wanted: add } : r));
        if (data && 'tmdbId' in data && data.kind === input.kind && data.tmdbId === input.tmdbId) return { ...data, wanted: add };
        return data;
      });
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: qk.discoverAll });
      void qc.invalidateQueries({ queryKey: qk.wanted });
    },
  });
}

/** A TMDB film/show's details, for the info page of a title that isn't in a library. */
export function useTmdbTitle(kind: 'movie' | 'show', tmdbId: number) {
  return useQuery({
    queryKey: qk.tmdbTitle(kind, tmdbId),
    queryFn: () => api.get<TmdbTitle>(`/api/discover/title/${kind}/${tmdbId}`),
    staleTime: 10 * 60_000,
    retry: false,
  });
}
