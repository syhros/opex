/**
 * Links that stay on the server being browsed. On a friend's server's pages (/s/<id>/…) a link
 * to a library page (home, a library, a title, a person, search, the player) goes to the same
 * page on that server; links to this server's own pages (lists, settings, admin) are unchanged.
 */
import { Link, Navigate, useNavigate, useRouterState } from '@tanstack/react-router';
import { useCallback, useContext, type ComponentProps } from 'react';
import { ItemScopeContext } from '@/lib/itemScope';
import { scopeFromPath } from '@/lib/serverScope';

const SCOPED = new Set(['/', '/library', '/library/$id', '/movie/$id', '/show/$id', '/episode/$id', '/person/$id', '/search', '/watch/$itemId']);

export function useServerScope(): number | null {
  const item = useContext(ItemScopeContext);
  const page = useRouterState({ select: (s) => scopeFromPath(s.location.pathname) });
  return item === undefined ? page : item;
}

/** Re-target navigation options at the friend's server's copy of the route, when in scope. */
export function scopeTarget<T>(opts: T, scope: number | null): T {
  const o = opts as { to?: unknown; params?: unknown };
  if (scope === null || typeof o.to !== 'string' || !SCOPED.has(o.to)) return opts;
  const to = o.to === '/' ? '/s/$serverId' : `/s/$serverId${o.to}`;
  const params = o.params && typeof o.params === 'object' ? { ...(o.params as object), serverId: String(scope) } : { serverId: String(scope) };
  return { ...o, to, params } as T;
}

/** A drop-in Link (same typed props) that stays on the server being browsed. */
export const ScopedLink = function ScopedLink(props: ComponentProps<typeof Link>) {
  const scope = useServerScope();
  return <Link {...scopeTarget(props, scope)} />;
} as unknown as typeof Link;

/** A drop-in Navigate (same typed props) that stays on the server being browsed. */
export const ScopedNavigate = function ScopedNavigate(props: ComponentProps<typeof Navigate>) {
  const scope = useServerScope();
  return <Navigate {...scopeTarget(props, scope)} />;
} as unknown as typeof Navigate;

export function useScopedNavigate(): ReturnType<typeof useNavigate> {
  const navigate = useNavigate();
  const scope = useServerScope();
  return useCallback(((opts: Parameters<typeof navigate>[0]) => navigate(scopeTarget(opts, scope))) as typeof navigate, [navigate, scope]);
}
