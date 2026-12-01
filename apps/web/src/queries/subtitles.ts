/** Subtitle overview, OpenSubtitles searches (free) and downloads. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ItemSubtitlesResponse, MissingScanInput, MissingScanStatus, SubtitleDownloadInput, SubtitleMatch, SubtitleSearchResponse } from '@opex/shared';
import { api } from '@/lib/api';

export const subtitleKeys = {
  item: (id: number) => ['item-subtitles', id] as const,
  search: (id: number, language: string) => ['subtitle-search', id, language] as const,
  scan: (scope: 'all' | number) => ['subtitle-scan', scope] as const,
};

export function useItemSubtitles(itemId: number, enabled = true) {
  return useQuery({
    queryKey: subtitleKeys.item(itemId),
    queryFn: () => api.get<ItemSubtitlesResponse>(`/api/items/${itemId}/subtitles`),
    enabled,
  });
}

/** What OpenSubtitles has for a film or episode. Free (no download is used), so it runs on open. */
export function useSubtitleSearch(itemId: number, language: string, enabled: boolean) {
  return useQuery({
    queryKey: subtitleKeys.search(itemId, language),
    queryFn: () => api.get<SubtitleSearchResponse>(`/api/items/${itemId}/subtitles/search`, { query: { language } }),
    enabled: enabled && !!language,
    staleTime: 10 * 60_000,
    retry: false,
  });
}

/** Download one result for a film or episode now. */
export function useDownloadSubtitle() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ itemId, language, match }: { itemId: number; language: string; match: SubtitleMatch }) =>
      api.post<{ results: { state: string; until?: string }[] }>(`/api/items/${itemId}/subtitles`, {
        language,
        pick: { subtitleId: match.subtitleId, osFileId: match.osFileId, release: match.release || undefined, hearingImpaired: match.hearingImpaired, fps: match.fps ?? undefined },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['item-subtitles'] });
      void qc.invalidateQueries({ queryKey: ['subtitle-search'] });
      void qc.invalidateQueries({ queryKey: ['item'] });
    },
  });
}

export function useMissingScan(scope: 'all' | number, enabled: boolean) {
  return useQuery({
    queryKey: subtitleKeys.scan(scope),
    queryFn: () => api.get<MissingScanStatus>('/api/admin/subtitles/scan', { query: scope === 'all' ? {} : { itemId: String(scope) } }),
    enabled,
    // While searching, and while picked downloads are still arriving.
    refetchInterval: (q) => {
      const s = q.state.data;
      if (s?.state === 'running') return 1000;
      return s?.groups.some((g) => g.entries.some((e) => e.state === 'found' && !e.downloaded)) ? 5000 : false;
    },
  });
}

export function useStartMissingScan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: MissingScanInput) => api.post<MissingScanStatus>('/api/admin/subtitles/scan', input),
    onSuccess: (s) => qc.setQueryData(subtitleKeys.scan(s.scope), s),
  });
}

export function useCancelMissingScan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (scope: 'all' | number) => api.del<MissingScanStatus>('/api/admin/subtitles/scan', { query: scope === 'all' ? {} : { itemId: String(scope) } }),
    onSuccess: (s) => qc.setQueryData(subtitleKeys.scan(s.scope), s),
  });
}

export function useDownloadPicks() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: SubtitleDownloadInput) => api.post<{ queued: number }>('/api/admin/subtitles/download', input),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['admin', 'dashboard'] }),
  });
}
