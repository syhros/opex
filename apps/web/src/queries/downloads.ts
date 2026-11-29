/** Downloads: Prowlarr release search, qBittorrent hand-off and live progress (SSE keeps the list fresh). */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  DownloadInfo,
  DownloadSettingsPatch,
  DownloadSettingsResponse,
  DownloadTestResult,
  ReleaseSearchInput,
  ReleaseSearchResponse,
} from '@opex/shared';
import { api, asArray } from '@/lib/api';
import { qk } from '@/lib/queryKeys';

export function useDownloads() {
  return useQuery({
    queryKey: qk.downloads,
    queryFn: async () => asArray<DownloadInfo>(await api.get<unknown>('/api/downloads')),
    // Server events patch the list; a slow poll covers a dropped event stream.
    refetchInterval: (q) => ((q.state.data ?? []).some((d) => !d.completedAt) ? 15_000 : false),
    staleTime: 5_000,
  });
}

/** The newest download for a film or show (or of one season / episode when given). */
export function useDownloadFor(kind: 'movie' | 'show', tmdbId: number | null | undefined) {
  const q = useDownloads();
  if (!tmdbId) return [] as DownloadInfo[];
  return (q.data ?? []).filter((d) => d.kind === kind && d.tmdbId === tmdbId);
}

/**
 * An unfinished download of a library film, show or episode (for its card): progress and whether
 * it can be watched yet. Null when nothing of it is downloading.
 */
export function useItemDownload(item: {
  id: number;
  kind: string;
}): { progress: number; canWatch: boolean } | null {
  const q = useDownloads();
  for (const d of q.data ?? []) {
    if (d.completedAt || d.state === 'completed') continue;
    if (item.kind === 'episode') {
      const f = d.files.find((x) => x.itemId === item.id);
      if (f && f.progress < 1) return { progress: f.progress, canWatch: f.canWatch };
    } else if (d.itemId === item.id && (item.kind === 'movie' || item.kind === 'show')) {
      return { progress: d.progress, canWatch: d.files.some((f) => f.canWatch) };
    }
  }
  return null;
}

/**
 * Whether release search is offered: an admin has connected a search provider and a download
 * client in Settings. A fresh install has neither, so it shows no download controls at all.
 */
export function useDownloadsReady(isAdmin: boolean): boolean {
  return !!useDownloadSettings(isAdmin).data?.configured;
}

export function useDownloadSettings(enabled = true) {
  return useQuery({
    queryKey: qk.downloadSettings,
    queryFn: () => api.get<DownloadSettingsResponse>('/api/downloads/settings'),
    enabled,
  });
}

export function useUpdateDownloadSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: DownloadSettingsPatch) =>
      api.put<DownloadSettingsResponse>('/api/downloads/settings', patch),
    onSuccess: (data) => qc.setQueryData(qk.downloadSettings, data),
  });
}

export function useTestDownloads() {
  return useMutation({ mutationFn: () => api.post<DownloadTestResult>('/api/downloads/test', {}) });
}

export function useReleaseSearch(input: ReleaseSearchInput | null) {
  return useQuery({
    queryKey: qk.releases((input ?? {}) as Record<string, unknown>),
    queryFn: ({ signal }) =>
      api.post<ReleaseSearchResponse>('/api/downloads/search', input, { signal }),
    enabled: !!input,
    staleTime: 10 * 60_000,
    gcTime: 30 * 60_000,
    retry: false,
  });
}

function upsert(list: DownloadInfo[] | undefined, d: DownloadInfo): DownloadInfo[] {
  const rest = (list ?? []).filter((x) => x.id !== d.id);
  return [d, ...rest].sort((a, b) => b.addedAt.localeCompare(a.addedAt));
}

export function useGrab() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (releaseId: string) => api.post<DownloadInfo>('/api/downloads', { releaseId }),
    onSuccess: (d) => qc.setQueryData<DownloadInfo[]>(qk.downloads, (prev) => upsert(prev, d)),
  });
}

export function useDownloadAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      action,
    }: {
      id: number;
      action: 'pause' | 'resume' | 'remove' | 'delete';
    }) => {
      if (action === 'pause' || action === 'resume')
        return api.post<DownloadInfo>(`/api/downloads/${id}/${action}`, {});
      await api.del(`/api/downloads/${id}`, {
        query: action === 'delete' ? { deleteFiles: '1' } : { fromQbit: '1' },
      });
      return null;
    },
    onSuccess: (d, v) =>
      qc.setQueryData<DownloadInfo[]>(qk.downloads, (prev) =>
        d ? upsert(prev, d) : (prev ?? []).filter((x) => x.id !== v.id),
      ),
  });
}
