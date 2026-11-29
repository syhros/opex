/** Profile → Friends: friends' servers you can watch, with a way into each of their libraries. */
import { Link } from '@tanstack/react-router';
import { Film, RefreshCw, Tv, Users } from 'lucide-react';
import { formatRelative } from '@/lib/format';
import { useMe } from '@/queries/auth';
import { useFriendServers, useRefreshFriendServer } from '@/queries/friends';
import { Button, IconButton } from '@/components/ui/Button';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/States';
import { SpeedTestButton } from '@/components/SpeedTest';

export function FriendsTab() {
  const servers = useFriendServers();
  const me = useMe();
  const refresh = useRefreshFriendServer();

  if (servers.isPending) return <Skeleton className="h-40" />;
  if (servers.isError) return <ErrorState error={servers.error} onRetry={() => void servers.refetch()} />;
  if (!servers.data.length) {
    return (
      <EmptyState title="No friends’ servers yet">
        {me.data?.isAdmin ? (
          <>
            Link a friend’s opex in{' '}
            <Link to="/admin" search={{ tab: 'sharing' }} className="text-accent-text hover:underline">
              Admin → Friends &amp; sharing
            </Link>
            , then their libraries show up here.
          </>
        ) : (
          'When your server’s admin links a friend’s opex, their libraries show up here.'
        )}
      </EmptyState>
    );
  }
  return (
    <ul className="mb-8 flex flex-col gap-3" data-testid="friend-servers">
      {servers.data.map((s) => (
        <li key={s.id} className="rounded-lg border border-line-2 bg-bg-1 p-4">
          <div className="flex items-start gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-pill bg-accent-soft text-accent-text">
              <Users className="size-5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="font-semibold">{s.name}</p>
              <p className={s.lastError ? 'text-sm text-danger' : 'text-sm text-fg-2'}>
                {s.lastError ?? (s.lastSeenAt ? `Reached ${formatRelative(s.lastSeenAt)}` : 'Not reached yet')}
              </p>
            </div>
            <IconButton label={`Check ${s.name} again`} onClick={() => refresh.mutate(s.id)} disabled={refresh.isPending}>
              <RefreshCw className="size-4" />
            </IconButton>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {s.libraries.map((l) => (
              <Link
                key={l.id}
                to="/s/$serverId/library/$id"
                params={{ serverId: String(s.id), id: String(l.id) }}
                className="inline-flex items-center gap-1.5 rounded-pill border border-line-2 px-3 py-1.5 text-sm hover:border-accent hover:text-accent-text"
              >
                {l.type === 'shows' ? <Tv className="size-4" /> : <Film className="size-4" />}
                {l.name}
              </Link>
            ))}
            {!s.libraries.length ? <span className="text-sm text-fg-2">Nothing shared with you right now.</span> : null}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Link to="/s/$serverId" params={{ serverId: String(s.id) }}>
              <Button size="sm" variant="primary" tabIndex={-1}>
                Browse {s.name}
              </Button>
            </Link>
            <SpeedTestButton serverId={s.id} />
          </div>
        </li>
      ))}
    </ul>
  );
}
