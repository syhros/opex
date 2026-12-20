/**
 * Titles on more than one server (joined libraries): finding every copy, and playing the best
 * one. See lib/playSource.ts for how the copy is chosen.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useCallback } from 'react';
import type { FriendSpeeds, ItemSummary, TitleSource, TitleSourcesResponse } from '@opex/shared';
import { api } from '@/lib/api';
import { friendIds, pickSource } from '@/lib/playSource';
import { scopeTarget, useServerScope } from '@/components/ScopedLink';
import { usePrefs } from '@/queries/auth';
import { toast } from '@/lib/toast';

type Title = Pick<ItemSummary, 'id' | 'kind' | 'title' | 'year' | 'sources'> & { tmdbId?: number | null };

/** Every copy of a film or show (yours and friends'), with joined libraries on. */
export function useTitleSources(item: Pick<Title, 'kind' | 'title' | 'year' | 'tmdbId'> | undefined) {
  const joined = usePrefs().joinedLibraries;
  const enabled = !!item && joined && (item.kind === 'movie' || item.kind === 'show');
  return useQuery({
    queryKey: ['title-sources', item?.kind, item?.tmdbId ?? null, item?.title, item?.year ?? null] as const,
    queryFn: async ({ signal }) =>
      (
        await api.get<TitleSourcesResponse>('/api/joined/sources', {
          query: { kind: item!.kind, title: item!.title, year: item!.year ?? undefined, tmdbId: item!.tmdbId ?? undefined },
          scope: null,
          signal,
        })
      ).sources,
    enabled,
    staleTime: 60_000,
  });
}

/** Open a copy: films play; a show opens on that server (its episodes and progress live there). */
export function useOpenSource() {
  const navigate = useNavigate();
  return useCallback(
    (kind: ItemSummary['kind'], s: Pick<TitleSource, 'serverId' | 'itemId'>) =>
      kind === 'show'
        ? void navigate(scopeTarget({ to: '/show/$id', params: { id: String(s.itemId) } }, s.serverId))
        : void navigate(scopeTarget({ to: '/watch/$itemId', params: { itemId: String(s.itemId) } }, s.serverId)),
    [navigate],
  );
}

/**
 * Play a title from its best copy: yours if you have it, otherwise the friend's server with the
 * best connection (a short speed test, kept for 10 minutes). With one copy it just plays.
 */
export function usePlayBest() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const scope = useServerScope();
  const open = useOpenSource();
  return useCallback(
    async (item: Pick<ItemSummary, 'id' | 'kind'>, sources: readonly TitleSource[] | null | undefined) => {
      if (!sources || sources.length < 2) return void navigate(scopeTarget({ to: '/watch/$itemId', params: { itemId: String(item.id) } }, scope));
      const ids = friendIds(sources);
      let speeds: FriendSpeeds = {};
      if (!sources.some((s) => s.serverId === null) && ids.length > 1) {
        const t = setTimeout(() => toast({ title: 'Checking which copy plays best…' }), 400);
        speeds = await qc
          .fetchQuery({
            queryKey: ['friend-speeds', ids.join(',')],
            queryFn: () => api.get<FriendSpeeds>('/api/friends/servers/speeds', { query: { ids: ids.join(',') }, scope: null }),
            staleTime: 10 * 60_000,
          })
          .catch(() => ({}));
        clearTimeout(t);
      }
      const best = pickSource(sources, speeds);
      if (best) open(item.kind, best);
    },
    [qc, navigate, scope, open],
  );
}
