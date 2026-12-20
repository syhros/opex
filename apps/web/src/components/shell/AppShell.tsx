import { Link, Outlet, useRouterState } from '@tanstack/react-router';
import { Bookmark, Home, Library, Maximize, Minimize, Search, User } from 'lucide-react';
import { forwardRef, lazy, Suspense, useEffect, useRef, useState, type FormEvent } from 'react';
import { cn } from '@/lib/cn';
import { useMe, usePrefs } from '@/queries/auth';
import { useFriendServers } from '@/queries/friends';
import { scopeFromPath } from '@/lib/serverScope';
import { useLibraries } from '@/queries/items';
import { pickLibrary, readLastLibrary } from '@/lib/lastLibrary';
import { typingTarget, useDesktopFullScreen } from '@/lib/desktopWindow';
import { Logo } from './Logo';
import { ScopedLink, useScopedNavigate } from '@/components/ScopedLink';
import { InstallBanner } from '@/components/InstallApp';
import { WhatsNew } from '@/components/WhatsNew';

const ProfileMenu = lazy(() => import('./ProfileMenu').then((m) => ({ default: m.ProfileMenu })));

const TABS = [
  { to: '/', label: 'Home', icon: Home, exact: true },
  { to: '/search', label: 'Search', icon: Search },
  { to: '/library', label: 'Library', icon: Library },
  { to: '/lists', label: 'My lists', icon: Bookmark },
  { to: '/settings', label: 'Profile', icon: User },
] as const;

/**
 * Joined libraries: a friend's title opened from your own grid is a visit, so the bar stays
 * yours (your Home, your libraries). Separate: the bar follows the friend's server you're on.
 */
function useOwnNav(): boolean {
  const prefs = usePrefs();
  const scope = useRouterState({ select: (st) => scopeFromPath(st.location.pathname) });
  return prefs.joinedLibraries && scope !== null;
}

function useActive() {
  const path = useRouterState({ select: (s) => s.location.pathname });
  const tab = useRouterState({ select: (s) => (s.location.search as { tab?: string }).tab });
  const onPlaylists = (path.startsWith('/lists') && tab === 'playlists') || path.startsWith('/playlist');
  return (to: string, exact?: boolean) => {
    if (exact) return path === to;
    if (to === '/library') return path.startsWith('/library');
    // "Watchlist" and "Playlists" are the two tabs of /lists.
    if (to === '/lists') return path.startsWith('/lists') && !onPlaylists;
    if (to === '/playlists') return onPlaylists;
    if (to === '/settings') return path.startsWith('/settings') || path.startsWith('/admin');
    return path.startsWith(to);
  };
}

export function AppShell() {
  return (
    <div data-testid="app-shell" className="min-h-dvh">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[70] focus:rounded-md focus:bg-bg-3 focus:px-4 focus:py-2"
      >
        Skip to content
      </a>
      <TopNav />
      <main
        id="main"
        className="min-h-dvh pb-[calc(var(--tabbar-h)+var(--safe-bottom)+1.5rem)] lg:pt-[var(--topnav-h)] lg:pb-12"
      >
        <Outlet />
      </main>
      <TabBar />
      <InstallBanner />
      <WhatsNew />
    </div>
  );
}

/** Mobile/tablet floating tab bar (hidden ≥1024px). */
function TabBar() {
  const isActive = useActive();
  const own = useOwnNav();
  const libraries = useLibraries(true, { local: own });
  const NavLink = own ? Link : ScopedLink;
  // The library on screen, else the last one viewed on this device (the page stores it after render).
  const path = useRouterState({ select: (s) => s.location.pathname });
  const onScreen = /^\/library\/(\d+)/.exec(path)?.[1];
  const firstLib = pickLibrary(libraries.data, onScreen ? Number(onScreen) : readLastLibrary());
  return (
    <nav
      data-testid="tabbar"
      aria-label="Primary"
      className="fixed inset-x-0 bottom-0 z-40 px-3 pb-[max(0.5rem,var(--safe-bottom))] lg:hidden"
    >
      <ul className="glass mx-auto flex h-[var(--tabbar-h)] max-w-lg items-stretch justify-around rounded-xl border border-line-2 px-1 shadow-pop">
        {TABS.map((t) => {
          const active = isActive(t.to, 'exact' in t ? t.exact : false) || (t.to === '/lists' && isActive('/playlists'));
          const Icon = t.icon;
          const cls = cn(
            'flex h-full min-w-11 flex-1 flex-col items-center justify-center gap-0.5 rounded-lg text-2xs font-medium transition-colors duration-[var(--dur-fast)]',
            active ? 'text-accent-text' : 'text-fg-2 hover:text-fg-0',
          );
          const inner = (
            <>
              <Icon className="size-[1.375rem]" strokeWidth={active ? 2.4 : 1.9} aria-hidden />
              <span>{t.label}</span>
            </>
          );
          return (
            <li key={t.to} className="flex flex-1">
              {t.to === '/library' ? (
                firstLib ? (
                  <NavLink to="/library/$id" params={{ id: String(firstLib.id) }} className={cls} aria-current={active ? 'page' : undefined}>
                    {inner}
                  </NavLink>
                ) : (
                  <NavLink to="/library" className={cls} aria-current={active ? 'page' : undefined}>
                    {inner}
                  </NavLink>
                )
              ) : t.to === '/lists' ? (
                // Watchlist and Playlists share one tab; the page has its own switch between them.
                <Link to="/lists" className={cls} aria-current={active ? 'page' : undefined}>
                  {inner}
                </Link>
              ) : (
                <Link to={t.to} className={cls} aria-current={active ? 'page' : undefined}>
                  {inner}
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** Desktop top nav (≥1024px): links, inline search, profile menu. */
function TopNav() {
  const isActive = useActive();
  const me = useMe();
  // "Separate" friends' libraries: each friend's server gets its own place in the bar.
  const prefs = usePrefs();
  const friends = useFriendServers();
  const scope = useRouterState({ select: (st) => scopeFromPath(st.location.pathname) });
  const friendServers = prefs.joinedLibraries ? [] : (friends.data ?? []);
  const own = useOwnNav();
  const libraries = useLibraries(true, { local: own });
  const NavLink = own ? Link : ScopedLink;
  const navigate = useScopedNavigate();
  const [scrolled, setScrolled] = useState(false);
  const [q, setQ] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  // Settings has its own search (for settings) in its sidebar, so this one steps aside there.
  const onSettings = useRouterState({ select: (st) => st.location.pathname.startsWith('/settings') });
  // Search has its own big box: a second one up here was two search fields on one screen.
  const onSearch = useRouterState({ select: (st) => st.location.pathname.startsWith('/search') });
  // Desktop app: F (or F11) toggles full screen for the whole window; the player has its own F.
  const desktopFs = useDesktopFullScreen();
  useEffect(() => {
    if (!desktopFs) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || typingTarget(e.target)) return;
      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        desktopFs.toggle();
      } else if (e.key === 'Escape' && desktopFs.fullScreen) desktopFs.leave();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [desktopFs]);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // "/" focuses search on desktop
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!inputRef.current) return;
      if (e.key === '/' && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
        e.preventDefault();
        inputRef.current.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void navigate({ to: '/search', search: { q: q.trim() || undefined } });
  };

  const linkCls = (active: boolean) =>
    cn(
      'rounded-pill px-3.5 py-2 text-base font-medium transition-colors',
      active ? 'text-fg-0 bg-bg-3/70' : scrolled ? 'text-fg-2 hover:text-fg-0' : 'text-fg-1 hover:text-fg-0 [text-shadow:0_1px_3px_rgb(0_0_0/0.6)]',
    );

  return (
    <header
      data-testid="topnav"
      className={cn(
        'fixed inset-x-0 top-0 z-40 hidden h-[var(--topnav-h)] items-center gap-6 px-10 transition-colors duration-[var(--dur-base)] lg:flex',
        // Over bright hero art (Django's white sky) the links need more than a light fade.
        scrolled ? 'glass border-b border-line-1' : 'bg-gradient-to-b from-bg-0/90 via-bg-0/50 to-transparent',
      )}
    >
      <NavLink to="/" aria-label="opex home" className="flex items-center gap-2 rounded-md">
        <Logo />
      </NavLink>
      <nav aria-label="Primary" className="flex items-center gap-1">
        <NavLink to="/" className={linkCls(isActive('/', true))} aria-current={isActive('/', true) ? 'page' : undefined} data-testid="nav-home">
          Home
        </NavLink>
        {(libraries.data ?? []).map((l) => (
          <NavLink
            key={l.id}
            to="/library/$id"
            params={{ id: String(l.id) }}
            className={linkCls(false)}
            activeProps={{ className: 'text-fg-0 bg-bg-3/70', 'aria-current': 'page' }}
          >
            {l.name}
          </NavLink>
        ))}
        <Link to="/lists" search={{ tab: 'watchlist' }} className={linkCls(isActive('/lists'))} aria-current={isActive('/lists') ? 'page' : undefined}>
          Watchlist
        </Link>
        <Link to="/lists" search={{ tab: 'playlists' }} className={linkCls(isActive('/playlists'))} aria-current={isActive('/playlists') ? 'page' : undefined}>
          Playlists
        </Link>
        {friendServers.length ? (
          <>
            <span aria-hidden className="mx-2 h-5 w-px bg-line-2" data-testid="nav-friends-divider" />
            {friendServers.map((f) => (
              <Link
                key={f.id}
                to="/s/$serverId"
                params={{ serverId: String(f.id) }}
                className={linkCls(scope === f.id)}
                aria-current={scope === f.id ? 'page' : undefined}
                data-testid="nav-friend-server"
              >
                {f.name}
              </Link>
            ))}
          </>
        ) : null}
      </nav>
      <div className="flex-1" />
      {/* Moves down out of the way of the desktop app's window buttons while they show. */}
      <div data-caption-dodge className="flex items-center gap-4">
      {onSettings || onSearch ? null : (
      <form role="search" onSubmit={submit} className="relative w-72">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-fg-2" aria-hidden />
        <input
          ref={inputRef}
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onFocus={() => {
            if (!window.location.pathname.startsWith('/search')) void navigate({ to: '/search' });
          }}
          placeholder="Search films, shows, people"
          aria-label="Search"
          className="h-10 w-full rounded-pill border border-line-2 bg-bg-2/80 pr-4 pl-9 text-sm outline-none focus:border-accent"
        />
      </form>
      )}
      {desktopFs ? (
        <button
          type="button"
          onClick={desktopFs.toggle}
          aria-label={desktopFs.fullScreen ? 'Exit full screen' : 'Full screen'}
          title={desktopFs.fullScreen ? 'Exit full screen (F)' : 'Full screen (F)'}
          data-testid="app-fullscreen"
          className="grid size-10 place-items-center rounded-pill text-fg-1 hover:bg-bg-3 hover:text-fg-0"
        >
          {desktopFs.fullScreen ? <Minimize className="size-4" /> : <Maximize className="size-4" />}
        </button>
      ) : null}
      <Suspense fallback={<AvatarButton initial={me.data?.username.slice(0, 1)} />}>
        <ProfileMenu />
      </Suspense>
      </div>
    </header>
  );
}

/** Round avatar button (also the Suspense fallback for the lazily loaded profile menu). */
export const AvatarButton = forwardRef<HTMLButtonElement, { initial?: string } & React.ButtonHTMLAttributes<HTMLButtonElement>>(function AvatarButton(
  { initial, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label="Profile menu"
      className="grid size-10 place-items-center rounded-pill bg-bg-3 text-sm font-semibold uppercase text-fg-0 hover:bg-bg-4"
      {...rest}
    >
      {initial ?? <User className="size-4" />}
    </button>
  );
});
