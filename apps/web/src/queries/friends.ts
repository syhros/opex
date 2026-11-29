import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CreateInviteInput, CreatedInvite, RemoteAccessStatus, RemoteServerInfo, SharingOverview, SharingSetupInput, SharingSetupStatus, SpeedTestResult } from '@opex/shared';
import { api } from '@/lib/api';

const SERVERS = ['friends', 'servers'] as const;
const SHARING = ['admin', 'sharing'] as const;

/** Friends' servers this server can watch (every signed-in user). */
export function useFriendServers() {
  return useQuery({ queryKey: SERVERS, queryFn: () => api.get<RemoteServerInfo[]>('/api/friends/servers'), staleTime: 60_000 });
}

export function useAddFriendServer() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { invite: string; name?: string }) => api.post<RemoteServerInfo>('/api/friends/servers', input),
    onSuccess: () => void qc.invalidateQueries({ queryKey: SERVERS }),
  });
}

export function useRefreshFriendServer() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.post<RemoteServerInfo>(`/api/friends/servers/${id}/refresh`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: SERVERS }),
  });
}

export function useRemoveFriendServer() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.del<unknown>(`/api/friends/servers/${id}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: SERVERS }),
  });
}

/** Admin: who this server shares with. */
export function useSharing() {
  return useQuery({ queryKey: SHARING, queryFn: () => api.get<SharingOverview>('/api/sharing') });
}

export function useCreateInvite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateInviteInput) => api.post<CreatedInvite>('/api/sharing/invites', input),
    onSuccess: () => void qc.invalidateQueries({ queryKey: SHARING }),
  });
}

export function useDeleteInvite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.del<unknown>(`/api/sharing/invites/${id}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: SHARING }),
  });
}

export function useUpdateLink() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, libraryIds }: { id: number; libraryIds: number[] }) => api.patch<SharingOverview>(`/api/sharing/links/${id}`, { libraryIds }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: SHARING }),
  });
}

export function useRevokeLink() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.del<unknown>(`/api/sharing/links/${id}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: SHARING }),
  });
}

const SETUP = ['admin', 'sharing', 'setup'] as const;

/** Admin: how friends' servers reach this one (Tailscale Funnel, a router port, or off). */
export function useSharingSetup() {
  return useQuery({
    queryKey: SETUP,
    queryFn: () => api.get<SharingSetupStatus>('/api/sharing/setup'),
    // Installing or signing in to Tailscale happens outside opex: keep looking until it's ready.
    refetchInterval: (q) => (q.state.data && (!q.state.data.tailscale.installed || !q.state.data.tailscale.running) ? 4000 : false),
  });
}

export function useUpdateSharingSetup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: SharingSetupInput) => api.put<SharingSetupStatus>('/api/sharing/setup', input),
    onSuccess: (data) => qc.setQueryData(SETUP, data),
  });
}

export function useSpeedTest() {
  return useMutation({ mutationFn: (id: number) => api.post<SpeedTestResult>(`/api/friends/servers/${id}/speedtest`) });
}

const REMOTE = ['admin', 'remote-access'] as const;

/** Admin: reaching your own opex from anywhere (Tailscale serve, private to your tailnet). */
export function useRemoteAccess() {
  return useQuery({
    queryKey: REMOTE,
    queryFn: () => api.get<RemoteAccessStatus>('/api/remote-access'),
    refetchInterval: (q) => (q.state.data && (!q.state.data.installed || !q.state.data.running) ? 4000 : false),
  });
}

export function useSetRemoteAccess() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { enabled: boolean; replace?: boolean }) => api.put<RemoteAccessStatus>('/api/remote-access', input),
    onSuccess: (data) => qc.setQueryData(REMOTE, data),
  });
}
