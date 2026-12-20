/**
 * Code-based TanStack Router tree (no codegen). Every page except Home (the landing route,
 * so it is in the entry chunk and saves a round trip before first content) is split with lazyRouteComponent.
 * Gating: setup status → /setup; /auth/me 401 → /login.
 */
import type { QueryClient } from '@tanstack/react-query';
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  redirect,
} from '@tanstack/react-router';
import { isApiError } from '@/lib/api';
import { hasPlayableDownloads } from '@/lib/offline';
import { meQuery, setupStatusQuery } from '@/queries/auth';
import { RootLayout, RouteError, NotFound, PendingBar } from '@/routes/RootLayout';
import { AuthedLayout } from '@/routes/AuthedLayout';
import { AppShell } from '@/components/shell/AppShell';
import { HomePage } from '@/routes/home/HomePage';
import { ADMIN_TAB_SECTION, SECTION_ALIASES, SECTION_IDS, type SectionId } from '@/routes/settings/sections';

export interface RouterContext {
  queryClient: QueryClient;
}

// ── search param helpers ─────────────────────────────────────────────────
const num = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
};
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : typeof v === 'number' ? String(v) : undefined);
function oneOf<T extends string>(v: unknown, allowed: readonly T[]): T | undefined {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : undefined;
}

// ── root ─────────────────────────────────────────────────────────────────
const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: RootLayout,
  errorComponent: RouteError,
  notFoundComponent: NotFound,
});

const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/setup',
  beforeLoad: async ({ context }) => {
    const status = await context.queryClient.fetchQuery(setupStatusQuery);
    if (status.complete) throw redirect({ to: '/' });
  },
  component: lazyRouteComponent(() => import('@/routes/setup/SetupPage'), 'SetupPage'),
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  validateSearch: (s: Record<string, unknown>): { redirect?: string } => ({ redirect: str(s.redirect) }),
  beforeLoad: async ({ context }) => {
    const status = await context.queryClient.ensureQueryData(setupStatusQuery);
    if (!status.hasAdmin) throw redirect({ to: '/setup' });
  },
  component: lazyRouteComponent(() => import('@/routes/LoginPage'), 'LoginPage'),
});

const authedRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'authed',
  beforeLoad: async ({ context, location }) => {
    // Both requests in parallel (index.html already preloaded them).
    const me = context.queryClient.ensureQueryData(meQuery);
    me.catch(() => undefined);
    try {
      const status = await context.queryClient.ensureQueryData(setupStatusQuery);
      if (!status.complete) throw redirect({ to: '/setup' });
      await me;
    } catch (e) {
      if (isApiError(e) && e.status === 401) {
        throw redirect({ to: '/login', search: { redirect: location.href === '/' ? undefined : location.href } });
      }
      // No connection to the server, and films saved on this device: go to them.
      if (unreachable(e) && hasPlayableDownloads()) throw redirect({ to: '/offline' });
      throw e;
    }
  },
  component: AuthedLayout,
});

/** The server can't be reached at all (as opposed to it answering with an error). */
function unreachable(e: unknown): boolean {
  if (isApiError(e)) return e.isNetwork;
  return e instanceof TypeError;
}

// ── downloads on this device: no sign-in, no server ─────────────────────
const offlineRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/offline',
  component: lazyRouteComponent(() => import('@/routes/offline/OfflinePage'), 'OfflinePage'),
});

const offlineWatchRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/offline/watch/$key',
  component: lazyRouteComponent(() => import('@/routes/offline/OfflinePlayerPage'), 'OfflinePlayerPage'),
});

const shellRoute = createRoute({ getParentRoute: () => authedRoute, id: 'shell', component: AppShell });

const homeRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/',
  component: HomePage,
});

const continueRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/continue',
  component: lazyRouteComponent(() => import('@/routes/ContinuePage'), 'ContinuePage'),
});

const libraryIndexPage = lazyRouteComponent(() => import('@/routes/LibraryPage'), 'LibraryIndexPage');
const libraryIndexRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/library',
  component: libraryIndexPage,
});

export const SORTS = ['title', 'year', 'added', 'rating', 'runtime', 'lastWatched'] as const;
export interface LibrarySearch {
  sort?: (typeof SORTS)[number];
  order?: 'asc' | 'desc';
  genre?: string;
  decade?: number;
  watched?: 'all' | 'watched' | 'unwatched' | 'inprogress';
  resolution?: '4K' | '1080p' | '720p' | 'SD';
  hdr?: 'any' | 'hdr' | 'sdr';
  channels?: 'stereo' | '5.1' | '7.1';
}
const librarySearch = (s: Record<string, unknown>): LibrarySearch => ({
  sort: oneOf(s.sort, SORTS),
  order: oneOf(s.order, ['asc', 'desc'] as const),
  genre: str(s.genre),
  decade: num(s.decade),
  watched: oneOf(s.watched, ['all', 'watched', 'unwatched', 'inprogress'] as const),
  resolution: oneOf(s.resolution, ['4K', '1080p', '720p', 'SD'] as const),
  hdr: oneOf(s.hdr, ['any', 'hdr', 'sdr'] as const),
  channels: oneOf(s.channels, ['stereo', '5.1', '7.1'] as const),
});
const libraryPage = lazyRouteComponent(() => import('@/routes/LibraryPage'), 'LibraryPage');
const libraryRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/library/$id',
  validateSearch: librarySearch,
  component: libraryPage,
});

const detail = lazyRouteComponent(() => import('@/routes/detail/DetailPage'), 'DetailPage');
const showSearch = (s: Record<string, unknown>): { season?: number } => ({ season: num(s.season) });
const episodePage = lazyRouteComponent(() => import('@/routes/detail/EpisodePage'), 'EpisodePage');
const personPage = lazyRouteComponent(() => import('@/routes/PersonPage'), 'PersonPage');
const movieRoute = createRoute({ getParentRoute: () => shellRoute, path: '/movie/$id', component: detail });
const showRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/show/$id',
  validateSearch: showSearch,
  component: detail,
});
const episodeRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/episode/$id',
  component: episodePage,
});

const titleRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/title/$kind/$tmdbId',
  component: lazyRouteComponent(() => import('@/routes/detail/TitlePage'), 'TitlePage'),
});

const personRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/person/$id',
  component: personPage,
});

export type SearchType = 'all' | 'films' | 'tv' | 'episodes' | 'people';
const searchSearch = (s: Record<string, unknown>): { q?: string; type?: SearchType } => ({
  q: str(s.q),
  type: oneOf(s.type, ['all', 'films', 'tv', 'episodes', 'people'] as const),
});
const searchPage = lazyRouteComponent(() => import('@/routes/SearchPage'), 'SearchPage');
// Watch together links: find the room, then open the player in it.
const partyRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/party/$code',
  component: lazyRouteComponent(() => import('@/routes/PartyJoinPage'), 'PartyJoinPage'),
});
const searchRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/search',
  validateSearch: searchSearch,
  component: searchPage,
});

export type WatchlistFilter = 'all' | 'films' | 'tv' | 'notstarted' | 'inprogress';
const listsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/lists',
  validateSearch: (
    s: Record<string, unknown>,
  ): { tab?: 'watchlist' | 'playlists'; filter?: WatchlistFilter; sort?: 'added' | 'title' | 'release' } => ({
    tab: oneOf(s.tab, ['watchlist', 'playlists'] as const),
    filter: oneOf(s.filter, ['all', 'films', 'tv', 'notstarted', 'inprogress'] as const),
    sort: oneOf(s.sort, ['added', 'title', 'release'] as const),
  }),
  component: lazyRouteComponent(() => import('@/routes/ListsPage'), 'ListsPage'),
});

const playlistRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/playlist/$id',
  component: lazyRouteComponent(() => import('@/routes/PlaylistPage'), 'PlaylistPage'),
});

const settingsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/settings',
  // ?tab=friends was the old Friends tab.
  validateSearch: (s: Record<string, unknown>): { section?: SectionId } => ({
    section:
      oneOf(s.section, SECTION_IDS) ??
      (typeof s.section === 'string' ? SECTION_ALIASES[s.section] : undefined) ??
      (s.tab === 'friends' ? 'friends' : undefined),
  }),
  component: lazyRouteComponent(() => import('@/routes/SettingsPage'), 'SettingsPage'),
});

// The Admin page is now the server sections of Settings; old links and bookmarks land there.
const adminRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/admin',
  beforeLoad: ({ search }) => {
    const tab = (search as { tab?: unknown }).tab;
    throw redirect({
      to: '/settings',
      search: { section: (typeof tab === 'string' ? ADMIN_TAB_SECTION[tab] : undefined) ?? 'overview' },
      replace: true,
    });
  },
});

export interface WatchSearch {
  playlist?: number;
  index?: number;
  t?: number;
  shuffle?: number;
  /** Watch together: join this room. */
  party?: string;
}
const watchSearch = (s: Record<string, unknown>): WatchSearch => ({
  playlist: num(s.playlist),
  index: num(s.index),
  // A start before 0 (a hand-edited or stale link) plays from the beginning, not an error.
  t: ((t) => (t === undefined ? undefined : Math.max(0, t)))(num(s.t)),
  shuffle: num(s.shuffle),
  party: str(s.party),
});
const playerPage = lazyRouteComponent(() => import('@/routes/player/PlayerPage'), 'PlayerPage');
// This server's player is drawn by PlayerHost in the signed-in layout (so it can shrink into
// the mini player and keep playing); the route only carries the address.
const watchRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/watch/$itemId',
  validateSearch: watchSearch,
  component: () => null,
});

// A friend's server: the same pages under /s/<serverId>/... (see lib/serverScope.ts).
const remoteRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/s/$serverId',
  component: lazyRouteComponent(() => import('@/routes/friends/RemoteLayout'), 'RemoteLayout'),
});
const remoteHomeRoute = createRoute({ getParentRoute: () => remoteRoute, path: '/', component: HomePage });
const remoteLibraryIndexRoute = createRoute({ getParentRoute: () => remoteRoute, path: 'library', component: libraryIndexPage });
const remoteLibraryRoute = createRoute({ getParentRoute: () => remoteRoute, path: 'library/$id', validateSearch: librarySearch, component: libraryPage });
const remoteMovieRoute = createRoute({ getParentRoute: () => remoteRoute, path: 'movie/$id', component: detail });
const remoteShowRoute = createRoute({ getParentRoute: () => remoteRoute, path: 'show/$id', validateSearch: showSearch, component: detail });
const remoteEpisodeRoute = createRoute({ getParentRoute: () => remoteRoute, path: 'episode/$id', component: episodePage });
const remotePersonRoute = createRoute({ getParentRoute: () => remoteRoute, path: 'person/$id', component: personPage });
const remoteSearchRoute = createRoute({ getParentRoute: () => remoteRoute, path: 'search', validateSearch: searchSearch, component: searchPage });
const remoteWatchRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/s/$serverId/watch/$itemId',
  validateSearch: watchSearch,
  component: playerPage,
});

// The stream window (opened from the player): no shell, no sign-in check — it only draws
// what the player in its opener window shows.
const streamRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/stream',
  component: lazyRouteComponent(() => import('@/routes/stream/StreamWindowPage'), 'StreamWindowPage'),
});

const routeTree = rootRoute.addChildren([
  setupRoute,
  streamRoute,
  loginRoute,
  offlineRoute,
  offlineWatchRoute,
  authedRoute.addChildren([
    shellRoute.addChildren([
      homeRoute,
      continueRoute,
      libraryIndexRoute,
      libraryRoute,
      movieRoute,
      showRoute,
      episodeRoute,
      titleRoute,
      personRoute,
      searchRoute,
      partyRoute,
      listsRoute,
      playlistRoute,
      settingsRoute,
      adminRoute,
      remoteRoute.addChildren([
        remoteHomeRoute,
        remoteLibraryIndexRoute,
        remoteLibraryRoute,
        remoteMovieRoute,
        remoteShowRoute,
        remoteEpisodeRoute,
        remotePersonRoute,
        remoteSearchRoute,
      ]),
    ]),
    watchRoute,
    remoteWatchRoute,
  ]),
]);

export function createAppRouter(queryClient: QueryClient) {
  return createRouter({
    routeTree,
    context: { queryClient },
    defaultPreload: 'intent',
    defaultPreloadStaleTime: 0,
    defaultPendingComponent: PendingBar,
    defaultPendingMs: 250,
    scrollRestoration: true,
  });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
