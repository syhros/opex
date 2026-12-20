/**
 * Signed-in devices: where an account is signed in, with a way to sign each one out. Your own
 * (Settings → Account), or any user's for admins (Users → Edit).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { AppWindow, LogOut, Monitor, Smartphone, Tablet, Tv } from 'lucide-react';
import type { DeviceSession } from '@opex/shared';
import { api, errorMessage } from '@/lib/api';
import { formatDate, formatRelative } from '@/lib/format';
import { toast } from '@/lib/toast';
import { Button } from '@/components/ui/Button';
import { ErrorState, Skeleton } from '@/components/ui/States';

const ICONS: Record<DeviceSession['kind'], typeof Monitor> = {
  desktop: Monitor,
  phone: Smartphone,
  tablet: Tablet,
  tv: Tv,
  app: AppWindow,
  unknown: Monitor,
};

/** Devices listed before "Show all": every browser that ever signed in stays until it's signed out. */
const PREVIEW = 6;

/** userId: an admin looking at someone's devices; omitted: your own. */
export function DeviceList({ userId, compact = false }: { userId?: number; compact?: boolean }) {
  const qc = useQueryClient();
  const [all, setAll] = useState(false);
  const base = userId === undefined ? '/api/me/sessions' : `/api/admin/users/${userId}/sessions`;
  const key = ['sessions', userId ?? 'me'];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<DeviceSession[]>(base) });
  const done = () => void qc.invalidateQueries({ queryKey: key });
  const signOut = useMutation({
    mutationFn: (id: string) => api.del(`${base}/${id}`),
    onSuccess: () => {
      toast({ title: 'Signed out', variant: 'success' });
      done();
    },
    onError: (e) => toast({ title: 'Couldn’t sign that device out', description: errorMessage(e), variant: 'error' }),
  });
  const signOutOthers = useMutation({
    mutationFn: () => (userId === undefined ? api.post<{ ended: number }>('/api/me/sessions/sign-out-others') : api.del<{ ended: number }>(base)),
    onSuccess: (r) => {
      toast({ title: r.ended === 1 ? 'Signed out 1 device' : `Signed out ${r.ended} devices`, variant: 'success' });
      done();
    },
    onError: (e) => toast({ title: 'Couldn’t sign out', description: errorMessage(e), variant: 'error' }),
  });

  if (q.isPending) return <Skeleton className="h-24" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  // This device first, then the most recently used.
  const rows = [...q.data].sort((a, b) => Number(b.current) - Number(a.current) || (Date.parse(b.lastSeenAt ?? '') || 0) - (Date.parse(a.lastSeenAt ?? '') || 0));
  const shown = all ? rows : rows.slice(0, PREVIEW);
  const others = rows.filter((r) => !r.current);
  if (!rows.length) return <p className="text-sm text-fg-2">Not signed in anywhere.</p>;

  return (
    <div className="flex flex-col gap-3" data-testid="device-list">
      <ul className="flex flex-col divide-y divide-line-1 rounded-lg border border-line-2 bg-bg-1">
        {shown.map((s) => {
          const Icon = ICONS[s.kind];
          return (
            <li key={s.id} className={compact ? 'flex items-center gap-3 px-3 py-2' : 'flex items-center gap-3 px-4 py-3'} data-testid="device-row">
              <Icon className="size-5 shrink-0 text-fg-2" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                  {s.name}
                  {s.current ? <span className="rounded-pill bg-accent-soft px-2 py-0.5 text-xs text-accent-text">This device</span> : null}
                </p>
                <p className="truncate text-xs text-fg-2">
                  {s.current ? 'Active now' : `Active ${formatRelative(s.lastSeenAt)}`}
                  {s.where ? ` · ${s.where === 'elsewhere' ? 'outside your network' : `on ${s.where}`}` : ''}
                  {s.ip ? ` (${s.ip.replace(/^::ffff:/, '')})` : ''} · signed in {formatDate(s.createdAt)}
                </p>
              </div>
              {s.current ? null : (
                <Button size="sm" variant="ghost" icon={<LogOut className="size-4" />} loading={signOut.isPending && signOut.variables === s.id} onClick={() => signOut.mutate(s.id)}>
                  Sign out
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {rows.length > shown.length ? (
        <div>
          <Button size="sm" variant="ghost" onClick={() => setAll(true)} data-testid="devices-show-all">
            Show all {rows.length}
          </Button>
        </div>
      ) : null}
      {others.length > 1 || (userId !== undefined && rows.length > 1) ? (
        <div>
          <Button size="sm" icon={<LogOut className="size-4" />} loading={signOutOthers.isPending} onClick={() => signOutOthers.mutate()} data-testid="sign-out-others">
            {userId === undefined || rows.some((r) => r.current) ? 'Sign out everywhere else' : 'Sign out everywhere'}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
