import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { useWindowVirtualizer } from '@tanstack/react-virtual';
import { ArrowDownAZ, ArrowUpAZ, ChevronDown, Film, Home, SlidersHorizontal, Tv, Users, X, ZoomIn, ZoomOut } from 'lucide-react';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { anchoredScroll, autoCols, gridCols, indexAt, maxCols, MIN_COLS, readZoom, saveZoom, stepCols, type GridGeometry } from '@/lib/gridZoom';
import { topOfView, useGridZoom } from '@/lib/useGridZoom';
import { cn } from '@/lib/cn';
import { useDocumentTitle, useIsDesktop } from '@/lib/hooks';
import { loadLibraryThrough, useContinue, useLibraries, useLibraryItems, type LibraryParams } from '@/queries/items';
import type { LibrarySearch } from '@/router';
import { LandscapeCard, PosterCard, PosterSkeleton } from '@/components/media/Cards';
import { Row, RowItem } from '@/components/media/Row';
import { Button } from '@/components/ui/Button';
import { Chip, Select } from '@/components/ui/Controls';
import { DropdownContent, DropdownLabel, DropdownMenu, DropdownRadioGroup, DropdownRadioItem, DropdownSeparator, DropdownTrigger } from '@/components/ui/Menu';
import { usePrefs } from '@/queries/auth';
import { useFriendServers } from '@/queries/friends';
import { pickLibrary, readLastLibrary, rememberLibrary } from '@/lib/lastLibrary';
import { Sheet } from '@/components/ui/Sheet';
import { PAGE_TITLE } from '@/components/shell/PageHeader';
import { EmptyState, ErrorState } from '@/components/ui/States';
import { ScopedNavigate, useScopedNavigate, useServerScope } from '@/components/ScopedLink';

const SORT_LABELS: Record<NonNullable<LibrarySearch['sort']>, string> = {
  title: 'Title',
  year: 'Year',
  added: 'Date added',
  rating: 'Rating',
  runtime: 'Runtime',
  lastWatched: 'Last watched',
};
const DEFAULT_ORDER: Record<NonNullable<LibrarySearch['sort']>, 'asc' | 'desc'> = {
  title: 'asc',
  year: 'desc',
  added: 'desc',
  rating: 'desc',
  runtime: 'desc',
  lastWatched: 'desc',
};

const GAP_X = 12;
const TEXT_H = 46;
const GAP_Y = 20;

export function LibraryIndexPage() {
  const libs = useLibraries();
  const target = pickLibrary(libs.data, readLastLibrary());
  if (target) return <ScopedNavigate to="/library/$id" params={{ id: String(target.id) }} replace />;
  return (
    <div className="page-x pt-[calc(var(--safe-top)+1.25rem)] lg:pt-8">
      <h1 className="text-2xl font-bold">Library</h1>
      {libs.isError ? <ErrorState error={libs.error} onRetry={() => void libs.refetch()} /> : null}
      {libs.data?.length === 0 ? (
        <EmptyState icon={<Film />} title="No libraries yet">
          An admin can add film and TV folders in Admin › Libraries.
        </EmptyState>
      ) : null}
    </div>
  );
}

export function LibraryPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const libraryId = Number(id);
  const search = useSearch({ strict: false }) as LibrarySearch;
  const navigate = useScopedNavigate();
  const libs = useLibraries();
  const library = libs.data?.find((l) => l.id === libraryId);
  // Friends' libraries sit in the same switcher, under each friend's name.
  const scope = useServerScope();
  const friends = useFriendServers();
  const friendLibs = (friends.data ?? []).filter((f) => f.id !== scope).flatMap((f) => f.libraries);
  const rawNavigate = useNavigate();
  const switchTo = (v: string) => {
    const [server, lib] = v.split(':');
    if (server === 'local') {
      if (lib === 'home') void rawNavigate({ to: '/' });
      else void rawNavigate({ to: '/library/$id', params: { id: lib! } });
    } else void rawNavigate({ to: '/s/$serverId/library/$id', params: { serverId: server!, id: lib! } });
  };
  useDocumentTitle(library?.name ?? 'Library');
  useEffect(() => {
    if (library) rememberLibrary(library.id);
  }, [library]);
  const isDesktop = useIsDesktop();
  const [filtersOpen, setFiltersOpen] = useState(false);

  const sort = search.sort ?? 'title';
  const order = search.order ?? DEFAULT_ORDER[sort];
  const params: LibraryParams = useMemo(
    () => ({
      sort,
      order,
      genre: search.genre,
      decade: search.decade,
      watched: search.watched,
      resolution: search.resolution,
      hdr: search.hdr,
      channels: search.channels,
    }),
    [sort, order, search.genre, search.decade, search.watched, search.resolution, search.hdr, search.channels],
  );
  // Joined libraries: friends' titles of the same kind in this server's own grid.
  const prefs = usePrefs();
  const joined = scope === null && prefs.joinedLibraries && friendLibs.some((l) => l.type === library?.type);
  const q = useLibraryItems(libraryId, params, 120, joined);
  const qc = useQueryClient();
  const first = q.data?.pages[0];
  const items = useMemo(() => q.data?.pages.flatMap((p) => p.items) ?? [], [q.data]);
  const total = first?.total ?? items.length;

  const setSearch = useCallback(
    (patch: Partial<LibrarySearch>) =>
      void navigate({ to: '/library/$id', params: { id }, search: { ...search, ...patch }, replace: true }),
    [navigate, id, search],
  );
  const activeFilters = [search.genre, search.decade, search.watched && search.watched !== 'all' ? search.watched : undefined, search.resolution, search.hdr, search.channels].filter(
    (v) => v !== undefined,
  ).length;

  // ── grid geometry ──
  const gridRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [scrollMargin, setScrollMargin] = useState(0);
  useLayoutEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const measure = () => {
      setWidth(el.clientWidth);
      setScrollMargin(el.getBoundingClientRect().top + window.scrollY);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [filtersOpen, isDesktop]);

  // Zoom: columns chosen for this library on this device (null: as many as suit the width).
  const zoomKey = `${scope ?? 'local'}:${libraryId}`;
  const [zoomState, setZoomState] = useState<{ key: string; cols: number | null } | null>(null);
  const chosen = zoomState?.key === zoomKey ? zoomState.cols : readZoom(zoomKey);
  const cols = gridCols(width, GAP_X, chosen);
  const geometry = (c: number): GridGeometry => {
    const w = (width - GAP_X * (c - 1)) / c;
    return { cols: c, cardW: w, rowH: Math.round(w * 1.5 + TEXT_H + GAP_Y), gapX: GAP_X, top: scrollMargin, left: gridRef.current?.getBoundingClientRect().left ?? 0, total };
  };
  const cardW = width > 0 ? (width - GAP_X * (cols - 1)) / cols : 120;
  const rowH = Math.round(cardW * 1.5 + TEXT_H + GAP_Y);
  const rowCount = Math.ceil(total / cols);

  const virtualizer = useWindowVirtualizer({
    count: rowCount,
    estimateSize: () => rowH,
    overscan: 3,
    scrollMargin,
    // Keep jumped-to rows clear of the fixed desktop top nav / the iOS status bar.
    scrollPaddingStart: isDesktop ? 80 : 24,
  });
  // A layout effect, so a zoom's new row heights are in place before the frame is drawn.
  useLayoutEffect(() => {
    virtualizer.measure();
  }, [rowH, cols, virtualizer]);

  const zooming = useRef(false);
  // A step asked for mid-animation (a held Ctrl + plus, a quick second click) runs when it ends,
  // instead of being dropped, so zooming several steps doesn't stutter.
  const queued = useRef<{ dir: -1 | 1; x: number; y: number } | null>(null);
  const zoomRef = useRef<(dir: -1 | 1, x: number, y: number) => void>(() => {});
  const zoom = (dir: -1 | 1, x: number, y: number) => {
    if (zooming.current) {
      queued.current = { dir, x, y };
      return;
    }
    if (width <= 0) return;
    const next = stepCols(cols, dir, width, GAP_X);
    if (next === cols) return;
    const from = geometry(cols);
    const to = geometry(next);
    const top = anchoredScroll(indexAt(from, x, y, window.scrollY), y, window.scrollY, from, to);
    const remembered = next === Math.min(autoCols(width, GAP_X), maxCols(width, GAP_X)) ? null : next;
    saveZoom(zoomKey, remembered);
    zooming.current = true;
    void animateGrid(gridRef.current, () => {
      flushSync(() => setZoomState({ key: zoomKey, cols: remembered }));
      window.scrollTo({ top, behavior: 'instant' });
      // The grid draws the rows for the new scroll position now, not on the next scroll event.
      window.dispatchEvent(new Event('scroll'));
    }).finally(() => {
      zooming.current = false;
      const q = queued.current;
      queued.current = null;
      // On the next frame, so the step uses the columns this one just drew.
      if (q) requestAnimationFrame(() => zoomRef.current(q.dir, q.x, q.y));
    });
  };
  zoomRef.current = zoom;
  const pageRef = useRef<HTMLDivElement>(null);
  useGridZoom(pageRef, zoom, total > 0);
  const zoomByButton = (dir: -1 | 1) => {
    const r = gridRef.current?.getBoundingClientRect();
    if (r) zoom(dir, r.left + r.width / 2, topOfView(r));
  };

  const virtualRows = virtualizer.getVirtualItems();
  const lastRow = virtualRows[virtualRows.length - 1];
  useEffect(() => {
    if (!lastRow) return;
    const needed = (lastRow.index + 1) * cols + cols * 2;
    if (needed > items.length && q.hasNextPage && !q.isFetchingNextPage) void q.fetchNextPage();
  }, [lastRow, cols, items.length, q]);

  // ── A–Z jump ──
  const letters = first?.letters ?? {};
  const letterKeys = Object.keys(letters);
  const jumpTo = async (letter: string) => {
    const idx = letters[letter];
    if (idx == null) return;
    // Load first (the screen's worth after the letter too), then scroll: while the grid sits
    // still it doesn't start loading pages of its own alongside these.
    await loadLibraryThrough(qc, libraryId, params, joined, idx + cols * 6);
    virtualizer.scrollToIndex(Math.floor(idx / cols), { align: 'start' });
  };

  const filterControls = (
    <FilterControls
      search={search}
      genres={first?.genres ?? []}
      decades={first?.decades ?? []}
      onChange={setSearch}
    />
  );

  return (
    <div ref={pageRef} className="page-x pt-[calc(var(--safe-top)+1.25rem)] lg:pt-8">
      <div className="mb-5 flex min-h-10 items-center gap-2 sm:gap-3">
        <h1 className={cn('mr-auto flex min-w-0 items-center', PAGE_TITLE)}>
          {(libs.data && libs.data.length > 1) || friendLibs.length || scope !== null ? (
            <DropdownMenu>
              <DropdownTrigger asChild>
                <button
                  type="button"
                  data-testid="library-switcher"
                  aria-label={`${library?.name ?? 'Library'}, switch library`}
                  className="-ml-1 flex min-w-0 items-center gap-1 rounded-md px-1 hover:bg-bg-3/60 data-[state=open]:bg-bg-3/60"
                >
                  <span className="truncate">{library?.name ?? 'Library'}</span>
                  <ChevronDown className="size-5 shrink-0 text-fg-2" aria-hidden />
                </button>
              </DropdownTrigger>
              <DropdownContent align="start">
                <DropdownRadioGroup value={`${scope ?? 'local'}:${libraryId}`} onValueChange={switchTo}>
                  {scope !== null ? <DropdownLabel>{friends.data?.find((f) => f.id === scope)?.name ?? 'Friend’s server'}</DropdownLabel> : null}
                  {(libs.data ?? []).map((l) => (
                    <DropdownRadioItem key={l.id} value={`${scope ?? 'local'}:${l.id}`}>
                      <span className="flex items-center gap-3">
                        {l.type === 'shows' ? <Tv className="size-4 text-fg-2" aria-hidden /> : <Film className="size-4 text-fg-2" aria-hidden />}
                        {l.name}
                      </span>
                    </DropdownRadioItem>
                  ))}
                  {friendLibs.length ? <DropdownSeparator /> : null}
                  {(friends.data ?? [])
                    .filter((f) => f.id !== scope && f.libraries.length)
                    .map((f) => (
                      <Fragment key={f.id}>
                        <DropdownLabel>
                          <span className="flex items-center gap-1.5">
                            <Users className="size-3.5" aria-hidden />
                            {f.name}
                          </span>
                        </DropdownLabel>
                        {f.libraries.map((l) => (
                          <DropdownRadioItem key={`${f.id}:${l.id}`} value={`${f.id}:${l.id}`}>
                            <span className="flex items-center gap-3">
                              {l.type === 'shows' ? <Tv className="size-4 text-fg-2" aria-hidden /> : <Film className="size-4 text-fg-2" aria-hidden />}
                              {l.name}
                            </span>
                          </DropdownRadioItem>
                        ))}
                      </Fragment>
                    ))}
                  {scope !== null ? (
                    <>
                      <DropdownSeparator />
                      <DropdownRadioItem value="local:home">
                        <span className="flex items-center gap-3">
                          <Home className="size-4 text-fg-2" aria-hidden />
                          Your libraries
                        </span>
                      </DropdownRadioItem>
                    </>
                  ) : null}
                </DropdownRadioGroup>
              </DropdownContent>
            </DropdownMenu>
          ) : (
            <span className="truncate">{library?.name ?? 'Library'}</span>
          )}
          {first ? <span className="ml-2 shrink-0 text-sm font-normal text-fg-2 tabular">{total.toLocaleString()}</span> : null}
        </h1>
        {/* Sort and its order in one menu, so the header is one row on a phone and every
            control is the same shape. */}
        <DropdownMenu>
          <DropdownTrigger asChild>
            <Button
              size="sm"
              variant="secondary"
              className="h-10 max-sm:px-2.5"
              data-testid="sort-select"
              aria-label={`Sort by ${SORT_LABELS[sort]}, ${order === 'asc' ? 'ascending' : 'descending'}`}
              icon={order === 'asc' ? <ArrowDownAZ className="size-4" /> : <ArrowUpAZ className="size-4" />}
            >
              <span className="max-sm:sr-only">{SORT_LABELS[sort]}</span>
            </Button>
          </DropdownTrigger>
          <DropdownContent align="end">
            <DropdownLabel>Sort by</DropdownLabel>
            <DropdownRadioGroup value={sort} onValueChange={(s) => setSearch({ sort: s as NonNullable<LibrarySearch['sort']>, order: undefined })}>
              {Object.entries(SORT_LABELS).map(([k, label]) => (
                <DropdownRadioItem key={k} value={k}>
                  {label}
                </DropdownRadioItem>
              ))}
            </DropdownRadioGroup>
            <DropdownSeparator />
            <DropdownRadioGroup value={order} onValueChange={(o) => setSearch({ order: o as 'asc' | 'desc' })}>
              <DropdownRadioItem value="asc">Ascending</DropdownRadioItem>
              <DropdownRadioItem value="desc">Descending</DropdownRadioItem>
            </DropdownRadioGroup>
          </DropdownContent>
        </DropdownMenu>
        {/* Pinching does this on touch screens. */}
        <div className="flex [@media(pointer:coarse)]:hidden" role="group" aria-label="Poster size">
          <Button
            size="sm"
            variant="secondary"
            className="h-10 rounded-r-none px-2.5"
            aria-label="Bigger posters"
            title="Bigger posters (Ctrl +)"
            data-testid="zoom-in"
            disabled={cols <= MIN_COLS}
            onClick={() => zoomByButton(-1)}
            icon={<ZoomIn className="size-4" />}
          />
          <Button
            size="sm"
            variant="secondary"
            className="h-10 rounded-l-none border-l border-line-1 px-2.5"
            aria-label="Smaller posters"
            title="Smaller posters (Ctrl −)"
            data-testid="zoom-out"
            disabled={cols >= maxCols(width, GAP_X)}
            onClick={() => zoomByButton(1)}
            icon={<ZoomOut className="size-4" />}
          />
        </div>
        <Button
          data-testid="filter-button"
          size="sm"
          className="h-10 max-sm:px-2.5"
          variant={activeFilters ? 'primary' : 'secondary'}
          aria-expanded={filtersOpen}
          aria-label={activeFilters ? `Filters, ${activeFilters} on` : 'Filters'}
          onClick={() => setFiltersOpen((o) => !o)}
          icon={<SlidersHorizontal className="size-4" />}
        >
          <span className="max-sm:sr-only">Filters</span>
          {activeFilters ? <span className="tabular">{activeFilters}</span> : null}
        </Button>
      </div>

      {isDesktop && filtersOpen ? <div className="mb-5 rounded-lg border border-line-2 bg-bg-1 p-4">{filterControls}</div> : null}
      {!isDesktop ? (
        <Sheet open={filtersOpen} onOpenChange={setFiltersOpen} title="Filters" side="bottom" footer={<Button variant="primary" className="w-full" onClick={() => setFiltersOpen(false)}>Show {total.toLocaleString()} titles</Button>}>
          {filterControls}
        </Sheet>
      ) : null}

      {activeFilters > 0 ? (
        <div className="mb-4 flex flex-wrap gap-2">
          <Chip
            onClick={() => setSearch({ genre: undefined, decade: undefined, watched: undefined, resolution: undefined, hdr: undefined, channels: undefined })}
          >
            <X className="size-3.5" /> Clear filters
          </Chip>
        </div>
      ) : null}

      {activeFilters === 0 ? <LibraryContinueRow libraryId={libraryId} /> : null}

      {q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
      {first && total === 0 ? (
        <EmptyState icon={<Film />} title={activeFilters ? 'No matches' : 'Nothing here yet'}>
          {activeFilters ? 'Try removing a filter.' : 'Items appear here as the library scan finds them.'}
        </EmptyState>
      ) : null}

      <div className="relative flex gap-4">
        <div ref={gridRef} data-testid="library-grid" className="min-w-0 flex-1" aria-busy={q.isPending}>
          {q.isPending ? (
            <div className="grid gap-x-3 gap-y-5" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
              {Array.from({ length: cols * 3 }, (_, i) => (
                <PosterSkeleton key={i} />
              ))}
            </div>
          ) : (
            <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
              {virtualRows.map((row) => (
                <div
                  key={row.key}
                  className="absolute inset-x-0 grid gap-x-3"
                  style={{
                    top: 0,
                    transform: `translateY(${row.start - virtualizer.options.scrollMargin}px)`,
                    height: rowH - GAP_Y,
                    gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
                  }}
                >
                  {Array.from({ length: cols }, (_, c) => {
                    const i = row.index * cols + c;
                    if (i >= total) return <div key={c} />;
                    const item = items[i];
                    return (
                      <div key={item ? `${item.remote?.serverId ?? 'l'}:${item.id}` : `s${i}`} className="min-w-0" data-grid-index={i}>
                        {item ? <PosterCard item={item} fade={false} /> : <PosterSkeleton />}
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          )}
        </div>
        {sort === 'title' && letterKeys.length > 1 ? (
          // Letters shrink to fit the screen, so the rail always runs to the last letter.
          <nav
            aria-label="Jump to letter"
            className="sticky top-[calc(var(--topnav-h)+1rem)] hidden max-h-[calc(100svh-var(--topnav-h)-2rem)] flex-col items-center justify-between self-start lg:flex"
            style={{ height: `min(${letterKeys.length * 1.5}rem, calc(100svh - var(--topnav-h) - 2rem))` }}
          >
            {letterKeys.map((l) => (
              <button
                key={l}
                type="button"
                onClick={() => void jumpTo(l)}
                className="grid min-h-0 w-6 flex-1 place-items-center rounded-xs text-2xs font-semibold text-fg-2 hover:bg-bg-3 hover:text-fg-0"
                aria-label={`Jump to ${l}`}
              >
                {l}
              </button>
            ))}
          </nav>
        ) : null}
      </div>
    </div>
  );
}

function FilterControls({
  search,
  genres,
  decades,
  onChange,
}: {
  search: LibrarySearch;
  genres: string[];
  decades: number[];
  onChange: (p: Partial<LibrarySearch>) => void;
}) {
  const group = 'flex flex-col gap-2';
  const label = 'text-xs font-semibold uppercase tracking-wide text-fg-2';
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
      <div className={group}>
        <span className={label}>Watched</span>
        <div className="flex flex-wrap gap-2">
          {(
            [
              ['all', 'All'],
              ['unwatched', 'Unwatched'],
              ['inprogress', 'In progress'],
              ['watched', 'Watched'],
            ] as const
          ).map(([v, l]) => (
            <Chip key={v} active={(search.watched ?? 'all') === v} onClick={() => onChange({ watched: v === 'all' ? undefined : v })}>
              {l}
            </Chip>
          ))}
        </div>
      </div>
      <div className={group}>
        <label className={label} htmlFor="f-genre">
          Genre
        </label>
        <Select id="f-genre" value={search.genre ?? ''} onChange={(e) => onChange({ genre: e.target.value || undefined })} className="h-10 text-sm">
          <option value="">Any genre</option>
          {genres.map((g) => (
            <option key={g} value={g}>
              {g}
            </option>
          ))}
        </Select>
      </div>
      <div className={group}>
        <label className={label} htmlFor="f-decade">
          Decade
        </label>
        <Select id="f-decade" value={search.decade ?? ''} onChange={(e) => onChange({ decade: e.target.value ? Number(e.target.value) : undefined })} className="h-10 text-sm">
          <option value="">Any decade</option>
          {decades.map((d) => (
            <option key={d} value={d}>
              {d}s
            </option>
          ))}
        </Select>
      </div>
      <div className={group}>
        <span className={label}>Resolution</span>
        <div className="flex flex-wrap gap-2">
          {(['4K', '1080p', '720p', 'SD'] as const).map((r) => (
            <Chip key={r} active={search.resolution === r} onClick={() => onChange({ resolution: search.resolution === r ? undefined : r })}>
              {r}
            </Chip>
          ))}
        </div>
      </div>
      <div className={group}>
        <span className={label}>Dynamic range</span>
        <div className="flex flex-wrap gap-2">
          {(
            [
              ['hdr', 'HDR'],
              ['sdr', 'SDR'],
            ] as const
          ).map(([v, l]) => (
            <Chip key={v} active={search.hdr === v} onClick={() => onChange({ hdr: search.hdr === v ? undefined : v })}>
              {l}
            </Chip>
          ))}
        </div>
      </div>
      <div className={group}>
        <span className={label}>Audio</span>
        <div className="flex flex-wrap gap-2">
          {(['stereo', '5.1', '7.1'] as const).map((c) => (
            <Chip key={c} active={search.channels === c} onClick={() => onChange({ channels: search.channels === c ? undefined : c })} className={cn(c === 'stereo' && 'capitalize')}>
              {c}
            </Chip>
          ))}
        </div>
      </div>
    </div>
  );
}

/** This library's part of Continue Watching, above the full grid. */
function LibraryContinueRow({ libraryId }: { libraryId: number }) {
  const q = useContinue();
  const items = (q.data ?? []).filter((i) => i.libraryId === libraryId);
  if (!items.length) return null;
  return (
    <div className="bleed-x mb-8">
      <Row title="Continue Watching" testId="library-row-continue" layout="landscape">
        {items.map((item, i) => (
          <RowItem key={item.id} layout="landscape">
            <LandscapeCard item={item} play splash priority={i < 2} />
          </RowItem>
        ))}
      </Row>
    </div>
  );
}

/**
 * Run a zoom's change as an animation where the browser can (View Transitions): each poster on
 * screen glides from its old place and size to its new one, and the ones arriving fade in. Only
 * the posters on screen take part, so a big library costs no more than a small one.
 */
function animateGrid(grid: HTMLElement | null, change: () => void): Promise<void> {
  const doc = document as Document & { startViewTransition?: (cb: () => void) => { finished: Promise<void> } };
  if (!grid || !doc.startViewTransition || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    change();
    return Promise.resolve();
  }
  const cards = () => Array.from(grid.querySelectorAll<HTMLElement>('[data-grid-index]'));
  const name = () => {
    for (const c of cards()) {
      const r = c.getBoundingClientRect();
      const onScreen = r.bottom > 0 && r.top < window.innerHeight;
      c.style.viewTransitionName = onScreen ? `grid-${c.dataset.gridIndex}` : '';
    }
  };
  name();
  document.documentElement.classList.add('grid-zooming');
  const t = doc.startViewTransition(() => {
    change();
    name();
  });
  return t.finished
    .catch(() => undefined)
    .finally(() => {
      for (const c of cards()) c.style.viewTransitionName = '';
      document.documentElement.classList.remove('grid-zooming');
    });
}
