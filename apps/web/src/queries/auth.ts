import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Me, SetupStatus, UserPrefs } from '@opex/shared';
import { DEFAULT_PREFS } from '@/lib/defaults';
import { api } from '@/lib/api';
import { qk } from '@/lib/queryKeys';
import { restartServerEvents } from '@/lib/sse';
import { claimOfflineFor } from '@/lib/offline';
import { clearUserApiCache } from '@/lib/userCache';

export const setupStatusQuery = {
  queryKey: qk.setupStatus,
  queryFn: () => api.get<SetupStatus>('/api/setup/status', { silent401: true }),
  staleTime: 60_000,
};

export const meQuery = {
  queryKey: qk.me,
  queryFn: async () => {
    const me = await api.get<Me>('/api/auth/me', { silent401: true });
    if (me?.id) void claimOfflineFor(me.id);
    return me;
  },
  staleTime: 5 * 60_000,
  retry: false,
};

export function useSetupStatus() {
  return useQuery(setupStatusQuery);
}

export function useMe() {
  return useQuery(meQuery);
}

/** Current prefs (from /auth/me), falling back to defaults. */
export function usePrefs(): UserPrefs {
  const { data } = useMe();
  return { ...DEFAULT_PREFS, ...(data?.prefs ?? {}) };
}

export function useLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { username: string; password: string }) =>
      api.post<Me>('/api/auth/login', body, { silent401: true }),
    onSuccess: (me) => {
      // A new sign-in: nothing cached for an earlier account may be shown to this one.
      void clearUserApiCache();
      void claimOfflineFor(me.id);
      qc.setQueryData(qk.me, me);
      restartServerEvents();
    },
  });
}

export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<{ ok: boolean }>('/api/auth/logout'),
    onSettled: () => {
      qc.clear();
      void clearUserApiCache();
    },
  });
}

export function useUpdatePrefs() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: Partial<UserPrefs>) => api.put<UserPrefs>('/api/me/prefs', patch),
    onMutate: async (patch) => {
      await qc.cancelQueries({ queryKey: qk.me });
      const prev = qc.getQueryData<Me>(qk.me);
      if (prev) qc.setQueryData<Me>(qk.me, { ...prev, prefs: { ...prev.prefs, ...patch } });
      return { prev };
    },
    onError: (_e, _p, ctx) => {
      if (ctx?.prev) qc.setQueryData(qk.me, ctx.prev);
    },
    onSuccess: (prefs) => {
      const prev = qc.getQueryData<Me>(qk.me);
      if (prev && prefs && typeof prefs === 'object') qc.setQueryData<Me>(qk.me, { ...prev, prefs: { ...prev.prefs, ...prefs } });
    },
  });
}
