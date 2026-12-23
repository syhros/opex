import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AnimeDiscoverResponse, DiscoverList, DiscoverResult, TmdbTitle, WantedEntry, WantedInput } from '@opex/shared';
import { api, asArray } from '@/lib/api';
import { qk } from '@/lib/queryKeys';
import { usePrefs } from '@/queries/auth';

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

/**
 * AniList's answer to the same search (only when "Anime from AniList" is on: the server says
 * `enabled: false` otherwise). Slower than TMDB's, as AniList is asked at most every 2.5 s.
 */
export function useAnimeDiscover(q: string, enabled: boolean) {
  return useQuery({
    queryKey: qk.discoverAnime(q),
    queryFn: ({ signal }) => api.get<AnimeDiscoverResponse>('/api/discover/anime', { query: { q }, signal }),
    enabled: enabled && q.length >= 3,
    staleTime: 10 * 60_000,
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
      const flip = (r: DiscoverResult) => (r.kind === input.kind && r.tmdbId === input.tmdbId ? { ...r, wanted: add } : r);
      qc.setQueriesData<DiscoverResult[] | TmdbTitle | AnimeDiscoverResponse>({ queryKey: qk.discoverAll }, (data) => {
        if (Array.isArray(data)) return data.map(flip);
        if (data && 'mapped' in data) return { ...data, mapped: data.mapped.map(flip) };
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

/** A TMDB list to browse (trending this week, popular, top rated), with library and watchlist status. */
export function useDiscoverList(list: DiscoverList, kind: 'movie' | 'show', enabled = true) {
  // Joined libraries: the server also says which friends have the titles you don't.
  const joined = usePrefs().joinedLibraries;
  return useQuery({
    queryKey: qk.discoverList(list, kind, joined),
    queryFn: async () => asArray<DiscoverResult>(await api.get<unknown>(`/api/discover/lists/${list}`, { query: joined ? { kind, joined: '1' } : { kind } })),
    enabled,
    staleTime: 30 * 60_000,
    retry: false,
  });
}
