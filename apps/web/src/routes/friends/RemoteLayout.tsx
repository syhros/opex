/**
 * Pages of a friend's server (/s/<serverId>/…): a slim banner saying whose library this is,
 * then the usual pages, whose data and artwork come through this server's proxy.
 */
import { Link, Outlet, useParams } from '@tanstack/react-router';
import { ArrowLeft, Users } from 'lucide-react';
import { useFriendServers } from '@/queries/friends';
import { EmptyState, Skeleton } from '@/components/ui/States';

export function RemoteLayout() {
  const { serverId } = useParams({ strict: false }) as { serverId: string };
  const servers = useFriendServers();
  const server = servers.data?.find((s) => String(s.id) === serverId);

  if (servers.isPending) return <Skeleton className="page-x mt-8 h-40" />;
  if (!server) {
    return (
      <div className="page-x py-16">
        <EmptyState title="That server isn’t linked">
          <Link to="/settings" search={{ section: 'friends' }} className="text-accent-text hover:underline">
            See your friends’ servers
          </Link>
        </EmptyState>
      </div>
    );
  }
  return (
    <>
      <div className="page-x flex items-center gap-3 border-b border-line-1 bg-bg-1 py-2 text-sm" data-testid="remote-banner">
        <Users className="size-4 shrink-0 text-accent-text" />
        <span className="min-w-0 flex-1 truncate">
          You’re watching <strong>{server.name}</strong>
          {server.lastError ? <span className="text-danger"> · {server.lastError}</span> : null}
        </span>
        <Link to="/" className="inline-flex items-center gap-1 font-medium text-accent-text hover:underline">
          <ArrowLeft className="size-4" /> Your library
        </Link>
      </div>
      <Outlet />
    </>
  );
}
