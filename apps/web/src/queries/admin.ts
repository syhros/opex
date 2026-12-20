import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type {
  AttentionItem,
  BenchmarkResult,
  DashboardResponse,
  FsBrowseResponse,
  HwInfo,
  Library,
  LibraryInput,
  LogEntry,
  ScanStatus,
  ServerSettings,
  SettingsResponse,
  StorageInfo,
  CacheMoveStatus,
} from '@opex/shared';
import { api, asArray } from '@/lib/api';
import { qk } from '@/lib/queryKeys';

export function useDashboard() {
  return useQuery({
    queryKey: qk.dashboard,
    queryFn: () => api.get<DashboardResponse>('/api/admin/dashboard'),
    refetchInterval: 5000,
  });
}

export function useKillStream() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (sid: string) => api.del<unknown>(`/api/admin/streams/${encodeURIComponent(sid)}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.dashboard }),
  });
}

/** What needs fixing; `ignored`: the issues the admin chose to ignore instead. */
export function useAttention(ignored = false) {
  return useQuery({
    queryKey: ignored ? [...qk.attention, 'ignored'] : qk.attention,
    queryFn: async () => asArray<AttentionItem>(await api.get<unknown>('/api/admin/attention', ignored ? { query: { ignored: '1' } } : undefined)),
  });
}

export const attentionKey = (a: AttentionItem) => `${a.reason}:${a.item?.id ?? 0}:${a.path ?? ''}`;

/** Read a file again (a "Couldn't read file" row); the list refreshes once it's had a moment. */
export function useReprobe() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (fileId: number) => api.post<{ ok: true }>(`/api/admin/attention/reprobe/${fileId}`),
    onSuccess: () => setTimeout(() => void qc.invalidateQueries({ queryKey: qk.attention }), 4000),
  });
}

/** Look at a file again (a "Looks damaged" row, once it's been replaced, say). */
export function useRecheckFile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (fileId: number) => api.post<{ ok: true }>(`/api/admin/attention/file-check/${fileId}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.attention }),
  });
}

/** A "Subtitles out of time" row's Apply: store the timing the check found. */
export function useApplySubtitleFix() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { fileId: number; subKey: string }) => api.post<{ ok: true }>(`/api/admin/attention/subtitle-timing/${v.fileId}`, { subKey: v.subKey }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.attention }),
  });
}

/** How many Needs-attention issues are ignored; ignore some, or list some (or, no keys, all) again. */
export function useAttentionDismissal() {
  const qc = useQueryClient();
  const count = useQuery({ queryKey: [...qk.attention, 'dismissed'], queryFn: () => api.get<{ count: number }>('/api/admin/attention/dismissed') });
  const refresh = () => void qc.invalidateQueries({ queryKey: qk.attention });
  const dismiss = useMutation({ mutationFn: (keys?: string[]) => api.post<{ dismissed: number }>('/api/admin/attention/dismiss', keys ? { keys } : {}), onSuccess: refresh });
  const restore = useMutation({
    mutationFn: (keys?: string[]) => api.post<{ ignored: number }>('/api/admin/attention/restore', keys ? { keys } : {}),
    onSuccess: refresh,
  });
  return { count: count.data?.count ?? 0, dismiss, restore };
}

/**
 * Retry Needs attention: the list empties, files that failed are read again, unmatched titles
 * are searched for again and every library gets a quick scan; the list comes back once that
 * has all finished, with only what's still wrong. `checking` is true until then.
 */
export function useAttentionRefresh() {
  const qc = useQueryClient();
  const scans = useScans();
  const [checking, setChecking] = useState(false);
  const start = useMutation({
    mutationFn: () => api.post<ScanStatus[]>('/api/admin/attention/refresh'),
    onSuccess: (list) => {
      qc.setQueryData<Record<number, ScanStatus>>(qk.scans, (prev) => ({ ...(prev ?? {}), ...Object.fromEntries(list.map((s) => [s.libraryId, s])) }));
      qc.setQueryData<AttentionItem[]>(qk.attention, []);
      setChecking(true);
    },
  });
  const busy = Object.values(scans.data ?? {}).some((s) => s.state !== 'idle' && s.state !== 'error');
  useEffect(() => {
    if (!checking) return;
    const done = () => {
      setChecking(false);
      void qc.invalidateQueries({ queryKey: qk.attention });
    };
    if (!busy) return done();
    const t = setTimeout(done, 10 * 60_000); // never spin for ever if an event is missed
    return () => clearTimeout(t);
  }, [checking, busy, qc]);
  return { refresh: () => start.mutate(), checking: checking || start.isPending, error: start.error };
}

export function useLogs(level: string, q: string) {
  return useQuery({
    queryKey: qk.logs(level, q),
    queryFn: async () => asArray<LogEntry>(await api.get<unknown>('/api/admin/logs', { query: { level, q } })),
    refetchInterval: 10_000,
  });
}

export function useSettings() {
  return useQuery({ queryKey: qk.settings, queryFn: () => api.get<SettingsResponse>('/api/settings') });
}

export function useSaveSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: Partial<ServerSettings> & { tmdbApiKey?: string }) => api.put<SettingsResponse>('/api/settings', patch),
    onSuccess: (data) => {
      if (data && typeof data === 'object') qc.setQueryData(qk.settings, data);
      else void qc.invalidateQueries({ queryKey: qk.settings });
    },
  });
}

/** Benchmark results may come back as one result or a list (one per encoder). */
export function normalizeBenchmark(data: unknown): BenchmarkResult[] {
  if (Array.isArray(data)) return data as BenchmarkResult[];
  if (data && typeof data === 'object') {
    const o = data as Record<string, unknown>;
    if (Array.isArray(o.results)) return o.results as BenchmarkResult[];
    if ('encoder' in o) return [o as unknown as BenchmarkResult];
  }
  return [];
}

export function useBenchmark(path: '/api/admin/hw/benchmark' | '/api/setup/benchmark') {
  return useMutation({
    mutationFn: async () => normalizeBenchmark(await api.post<unknown>(path)),
  });
}

export function useHwInfo(path: '/api/setup/hw' | '/api/admin/hw' = '/api/setup/hw') {
  return useQuery({ queryKey: [...qk.hw, path], queryFn: () => api.get<HwInfo>(path), staleTime: 5 * 60_000 });
}

// ── Libraries ────────────────────────────────────────────────────────────

export function useFsBrowse(path: string | null, enabled: boolean) {
  return useQuery({
    queryKey: qk.fs(path),
    queryFn: () => api.get<FsBrowseResponse>('/api/fs/browse', { query: { path: path ?? undefined } }),
    enabled,
  });
}

export function useCreateLibrary(path: '/api/libraries' | '/api/setup/libraries' = '/api/libraries') {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: LibraryInput) => api.post<Library>(path, input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.libraries });
      void qc.invalidateQueries({ queryKey: qk.setupStatus });
    },
  });
}

export function useUpdateLibrary() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...input }: Partial<LibraryInput> & { id: number }) => api.patch<Library>(`/api/libraries/${id}`, input),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.libraries }),
  });
}

export function useDeleteLibrary() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.del<unknown>(`/api/libraries/${id}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.libraries });
      void qc.invalidateQueries({ queryKey: qk.home });
    },
  });
}

export function useScanLibrary() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, mode }: { id: number; mode: 'full' | 'incremental' }) =>
      api.post<ScanStatus | unknown>(`/api/libraries/${id}/scan`, { mode }),
    onSuccess: (data, { id, mode }) => {
      const status: ScanStatus =
        data && typeof data === 'object' && 'state' in data
          ? (data as ScanStatus)
          : { libraryId: id, state: 'queued', mode, progress: null, filesSeen: 0, filesTotal: null, message: null, startedAt: null };
      qc.setQueryData<Record<number, ScanStatus>>(qk.scans, (prev) => ({ ...(prev ?? {}), [id]: status }));
    },
  });
}

/** Live scan states, fed by SSE `scan` events (and seeded from libraries). */
export function useScans() {
  return useQuery<Record<number, ScanStatus>>({
    queryKey: qk.scans,
    queryFn: () => ({}),
    staleTime: Infinity,
    gcTime: Infinity,
  });
}

/** Admin one-shot actions that return `{ count }` and refresh the dashboard/attention lists. */
export function useAdminAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ method, path }: { method: 'post' | 'del'; path: '/api/admin/jobs/retry-failed' | '/api/admin/jobs/failed' | '/api/admin/matching/retry' | '/api/admin/subtitles/download-missing' }) =>
      method === 'post' ? api.post<{ count: number }>(path) : api.del<{ count: number }>(path),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.dashboard });
      void qc.invalidateQueries({ queryKey: qk.attention });
    },
  });
}

/** Where the data folder and cache live; polls while the cache is being moved. */
export function useStorage() {
  return useQuery({
    queryKey: ['admin', 'storage'] as const,
    queryFn: () => api.get<StorageInfo>('/api/admin/storage'),
    refetchInterval: (q) => (q.state.data?.move.state === 'moving' ? 1000 : false),
  });
}

/** Move the cache to `path` (null = back to the default folders). */
export function useMoveCache() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (path: string | null) => api.post<CacheMoveStatus>('/api/admin/storage/cache', { path }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['admin', 'storage'] }),
  });
}
