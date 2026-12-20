import { Link, useSearch } from '@tanstack/react-router';
import { Check, Clock, Download, ExternalLink, Plus, Search as SearchIcon, SearchX, X } from 'lucide-react';
import type { AnimeSearchResult, DiscoverResult, ItemSummary, PersonSummary, SearchResponse } from '@opex/shared';
import { useEffect, useRef, useState } from 'react';
import { formatRuntime, itemSubtitle } from '@/lib/format';
import { PageHeader } from '@/components/shell/PageHeader';
import { useDebounced, useDocumentTitle } from '@/lib/hooks';
import { useSearch as useSearchQuery } from '@/queries/items';
import { useAnimeDiscover, useDiscover, useToggleWanted } from '@/queries/discover';
import { useClearRecentSearches, useRecentSearches, useRecordSearch } from '@/queries/lists';
import { Button, IconButton } from '@/components/ui/Button';
import { TmdbPoster } from '@/components/media/TmdbPoster';
import { toast } from '@/lib/toast';
import type { SearchType } from '@/router';
import { Artwork } from '@/components/media/Artwork';
import { ItemLink } from '@/components/media/ItemLink';
import { Chip } from '@/components/ui/Controls';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/States';
import { ReleaseSearchDialog, type ReleaseSearchTarget } from '@/components/downloads/ReleaseSearchDialog';
import { useMe, usePrefs } from '@/queries/auth';
import { DiscoverRow } from '@/components/media/DiscoverRow';
import { useDownloadsReady } from '@/queries/downloads';
import { useScopedNavigate } from '@/components/ScopedLink';
import { currentScope } from '@/lib/serverScope';
import { safeHref } from '../lib/safeHref';

const CHIPS: { id: SearchType; label: string; count: (r: SearchResponse) => number }[] = [
  { id: 'all', label: 'All', count: (r) => r.counts.films + r.counts.shows + r.counts.episodes + r.counts.people },
  { id: 'films', label: 'Films', count: (r) => r.counts.films },
  { id: 'tv', label: 'TV', count: (r) => r.counts.shows },
  { id: 'episodes', label: 'Episodes', count: (r) => r.counts.episodes },
  { id: 'people', label: 'People', count: (r) => r.counts.people },
];

export function SearchPage() {
  useDocumentTitle('Search');
  const search = useSearch({ strict: false }) as { q?: string; type?: SearchType };
  const navigate = useScopedNavigate();
  const [text, setText] = useState(search.q ?? '');
  const type = search.type ?? 'all';
  const debounced = useDebounced(text.trim(), 250);
  const results = useSearchQuery(debounced, type);
  const recent = useRecentSearches();
  const record = useRecordSearch();
  const clear = useClearRecentSearches();
  const inputRef = useRef<HTMLInputElement>(null);

  // URL → input: follow external changes to ?q (top-nav search, back/forward, a /search link).
  const urlQ = search.q ?? '';
  const syncedQ = useRef(urlQ);
  useEffect(() => {
    if (urlQ !== syncedQ.current) {
      syncedQ.current = urlQ;
      setText(urlQ);
    }
  }, [urlQ]);

  // Input → URL: keep ?q in the URL (replace, no history spam).
  useEffect(() => {
    if (syncedQ.current !== debounced) {
      syncedQ.current = debounced;
      void navigate({ to: '/search', search: (p: { q?: string; type?: SearchType }) => ({ ...p, q: debounced || undefined }), replace: true });
    }
  }, [debounced, navigate]);

  useEffect(() => {
    // Autofocus on desktop; on iOS focusing without a tap doesn't raise the keyboard anyway.
    if (window.matchMedia?.('(pointer: fine)').matches) inputRef.current?.focus();
  }, []);

  const remember = () => {
    if (debounced.length >= 2) record.mutate(debounced);
  };

  const setType = (t: SearchType) => void navigate({ to: '/search', search: (p: { q?: string; type?: SearchType }) => ({ ...p, type: t === 'all' ? undefined : t }), replace: true });
  const r = results.data;
  const capped = type === 'all';
  const showFilms = type === 'all' || type === 'films';
  const showTv = type === 'all' || type === 'tv';
  const showEps = type === 'all' || type === 'episodes';
  const showPeople = type === 'all' || type === 'people';
  const total = r ? CHIPS[0]!.count(r) : 0;
  // TMDB titles "not in your library" are about this server's library, not a friend's.
  const discoverOn = (type === 'all' || type === 'films' || type === 'tv') && currentScope() === null;
  const discover = useDiscover(debounced, discoverOn);
  const anime = useAnimeDiscover(debounced, discoverOn);
  const fromAnilist = anime.data?.enabled ? anime.data : null;
  const tmdbFound = discover.data ?? [];
  const ofType = (kind: 'movie' | 'show') => type === 'all' || (type === 'films' ? kind === 'movie' : kind === 'show');
  // AniList's shows TMDB didn't find under this name (romaji titles) join TMDB's; the rest,
  // which nothing ties to TMDB, are listed apart, with a link to AniList.
  const notInLibrary = [...tmdbFound, ...(fromAnilist?.mapped ?? []).filter((m) => !tmdbFound.some((d) => d.kind === m.kind && d.tmdbId === m.tmdbId))].filter(
    (d) => !d.inLibraryItemId && ofType(d.kind),
  );
  const anilistOnly = (fromAnilist?.other ?? []).filter((a) => ofType(a.format === 'MOVIE' ? 'movie' : 'show') && !tmdbFound.some((d) => sameAnime(a, d)));

  return (
    <>
      <div className="page-x pt-[calc(var(--safe-top)+1.25rem)] lg:pt-8">
        <PageHeader title="Search" />
        <form
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            remember();
            inputRef.current?.blur();
          }}
          className="relative mb-4"
        >
          <SearchIcon className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-fg-2" aria-hidden />
          <input
            ref={inputRef}
            data-testid="search-input"
            type="search"
            enterKeyHint="search"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Films, shows, episodes, people"
            aria-label="Search your library"
            className="h-12 w-full rounded-pill border border-line-2 bg-bg-2 pr-12 pl-12 text-md outline-none focus:border-accent"
          />
          {text ? (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                setText('');
                inputRef.current?.focus();
              }}
              className="absolute top-1/2 right-2 grid size-9 -translate-y-1/2 place-items-center rounded-pill text-fg-2 hover:bg-bg-3 hover:text-fg-0"
            >
              <X className="size-4" />
            </button>
          ) : null}
        </form>

        <div className="no-scrollbar fade-right -mx-4 mb-6 flex gap-2 overflow-x-auto px-4" role="group" aria-label="Filter results">
          {CHIPS.map((c) => (
            <Chip key={c.id} data-testid={`search-chip-${c.id}`} active={type === c.id} count={r && debounced ? c.count(r) : null} onClick={() => setType(c.id)}>
              {c.label}
            </Chip>
          ))}
        </div>

        {!debounced ? (
          <RecentList
            items={recent.data ?? []}
            onPick={(q) => {
              setText(q);
              record.mutate(q);
            }}
            onRemove={(q) => clear.mutate(q)}
            onClear={() => clear.mutate(undefined)}
          />
        ) : results.isError ? (
          <ErrorState error={results.error} onRetry={() => void results.refetch()} />
        ) : !r ? (
          <ResultsSkeleton />
        ) : total === 0 && !notInLibrary.length && !anilistOnly.length ? (
          <EmptyState icon={<SearchX />} title={`No results for “${debounced}”`}>
            Check the spelling, or try a person, a genre or an episode title.
          </EmptyState>
        ) : (
          <div className="flex flex-col gap-8" onClick={remember} aria-live="polite">
            {showFilms && r.films.length ? <ItemGroup title="Films" count={r.counts.films} items={r.films} onAll={capped ? () => setType('films') : undefined} /> : null}
            {showTv && r.shows.length ? <ItemGroup title="TV" count={r.counts.shows} items={r.shows} onAll={capped ? () => setType('tv') : undefined} /> : null}
            {discoverOn && notInLibrary.length ? <DiscoverGroup results={notInLibrary} anilist={!!fromAnilist} /> : null}
            {discoverOn && anilistOnly.length ? <AnilistGroup results={anilistOnly} /> : null}
            {showEps && r.episodes.length ? <ItemGroup title="Episodes" count={r.counts.episodes} items={r.episodes} landscape onAll={capped ? () => setType('episodes') : undefined} /> : null}
            {showPeople && r.people.length ? <PeopleGroup people={r.people} count={r.counts.people} onAll={capped ? () => setType('people') : undefined} /> : null}
          </div>
        )}
      </div>
      {/* Outside the padded column, so the rows scroll edge to edge like Home's. */}
      {!debounced && discoverOn ? <BrowseLists films={showFilms} tv={showTv} /> : null}
    </>
  );
}

/** Before you type: TMDB's popular and top rated titles, each list switched on or off in Settings → Home. */
function BrowseLists({ films, tv }: { films: boolean; tv: boolean }) {
  const { searchLists } = usePrefs();
  const lists = [...(searchLists.popular ? (['popular'] as const) : []), ...(searchLists.topRated ? (['top_rated'] as const) : [])];
  const kinds = [...(films ? (['movie'] as const) : []), ...(tv ? (['show'] as const) : [])];
  if (!lists.length || !kinds.length) return null;
  return (
    <div className="mt-8 flex flex-col gap-8" data-testid="search-browse">
      {lists.flatMap((list) => kinds.map((kind) => <DiscoverRow key={`${list}-${kind}`} list={list} kind={kind} />))}
    </div>
  );
}

/** On All, each group shows this many, with "See all" for the rest, so films don't bury shows and people. */
const ALL_CAP = 8;

function GroupHeading({ title, count, onAll }: { title: string; count: number; onAll?: () => void }) {
  return (
    <div className="mb-2 flex items-baseline justify-between gap-3">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-fg-2">
        {title} <span className="tabular">({count})</span>
      </h2>
      {onAll && count > ALL_CAP ? (
        <button type="button" onClick={onAll} className="text-sm font-medium text-fg-1 hover:text-fg-0" data-testid="search-see-all">
          See all {count.toLocaleString()}
        </button>
      ) : null}
    </div>
  );
}

/** A result's second line without the kind: the group heading already says Films or TV. */
function groupSubtitle(it: ItemSummary): string {
  if (it.kind === 'movie') return [it.year, formatRuntime(it.runtimeMin)].filter(Boolean).join(' · ');
  if (it.kind === 'show') return [it.year, it.episodeCount ? `${it.episodeCount} episodes` : null].filter(Boolean).join(' · ');
  return itemSubtitle(it);
}

function ItemGroup({ title, count, items, landscape, onAll }: { title: string; count: number; items: ItemSummary[]; landscape?: boolean; onAll?: () => void }) {
  return (
    <section>
      <GroupHeading title={title} count={count} onAll={onAll} />
      <ul className="grid grid-cols-1 gap-1 lg:grid-cols-2">
        {(onAll ? items.slice(0, ALL_CAP) : items).map((it) => (
          <li key={it.id}>
            <ItemLink item={it} testId="search-result" className="flex items-center gap-3 rounded-md p-2 hover:bg-bg-2">
                <Artwork
                  image={landscape ? (it.still ?? it.backdrop) : it.poster}
                  alt=""
                  aspect={landscape ? 'landscape' : 'poster'}
                  sizes={landscape ? '112px' : '48px'}
                  width={landscape ? 240 : 160}
                  widths={landscape ? [160, 240, 320] : [160, 240]}
                  className={landscape ? 'w-28 shrink-0' : 'w-12 shrink-0'}
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{it.title}</p>
                  <p className="truncate text-sm text-fg-2">{groupSubtitle(it)}</p>
                </div>
            </ItemLink>
          </li>
        ))}
      </ul>
    </section>
  );
}

const titleKey = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** An AniList result TMDB's search already has (a film the ID list doesn't tie, say). */
function sameAnime(a: AnimeSearchResult, d: DiscoverResult): boolean {
  const names = [a.title, a.altTitle].filter((t): t is string => !!t).map(titleKey);
  return names.includes(titleKey(d.title)) && (a.year === null || d.year === null || Math.abs(a.year - d.year) <= 1);
}

/** TMDB titles you don't have: add them to your watchlist to keep track. */
function DiscoverGroup({ results, anilist }: { results: DiscoverResult[]; anilist: boolean }) {
  const toggle = useToggleWanted();
  const me = useMe();
  const canSearch = useDownloadsReady(!!me.data?.isAdmin);
  const [releases, setReleases] = useState<ReleaseSearchTarget | null>(null);
  return (
    <section data-testid="discover-results">
      <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-fg-2">Not in your library</h2>
      <ul className="grid grid-cols-1 gap-1 lg:grid-cols-2">
        {results.map((d) => (
          <li key={`${d.kind}-${d.tmdbId}`} className="flex items-center gap-3 rounded-md p-2 hover:bg-bg-2">
            {/* Opens the title's info page, as a watchlist title not in a library does. */}
            <Link
              to="/title/$kind/$tmdbId"
              params={{ kind: d.kind, tmdbId: String(d.tmdbId) }}
              data-testid="discover-result"
              aria-label={`${d.title}${d.year ? `, ${d.year}` : ''}, not in your library`}
              className="flex min-w-0 flex-1 items-center gap-3"
            >
              <TmdbPoster url={d.posterUrl} title={d.title} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{d.title}</p>
                <p className="truncate text-sm text-fg-2">
                  {[d.kind === 'movie' ? 'Film' : 'TV', d.year, d.rating ? `★ ${d.rating}` : null, d.via === 'anilist' ? 'via AniList' : null].filter(Boolean).join(' · ')}
                </p>
                {d.overview ? <p className="line-clamp-2 text-xs text-fg-2">{d.overview}</p> : null}
              </div>
            </Link>
            {canSearch ? (
              <IconButton
                label={`Search for releases of ${d.title}`}
                variant="secondary"
                size="sm"
                data-testid="discover-search-releases"
                onClick={() => setReleases({ kind: d.kind, tmdbId: d.tmdbId, title: d.title, year: d.year })}
              >
                <Download className="size-4" />
              </IconButton>
            ) : null}
            <Button
              size="sm"
              variant={d.wanted ? 'primary' : 'secondary'}
              aria-pressed={d.wanted}
              data-testid="discover-watchlist"
              onClick={(e) => {
                e.stopPropagation();
                toggle.mutate(
                  { add: !d.wanted, input: { kind: d.kind, tmdbId: d.tmdbId, title: d.title, year: d.year, overview: d.overview, posterPath: d.posterPath } },
                  { onSuccess: () => toast({ title: d.wanted ? `Removed ${d.title} from your Watchlist` : `Added ${d.title} to your Watchlist` }) },
                );
              }}
            >
              {d.wanted ? <Check className="size-4" /> : <Plus className="size-4" />} {d.wanted ? 'On Watchlist' : 'Watchlist'}
            </Button>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-2xs text-fg-3">{anilist ? 'Search results from TMDB and AniList.' : 'Search results from TMDB.'}</p>
      {releases ? <ReleaseSearchDialog open target={releases} onOpenChange={(v) => !v && setReleases(null)} /> : null}
    </section>
  );
}

const FORMAT: Record<string, string> = { TV: 'TV', TV_SHORT: 'TV short', MOVIE: 'Film', SPECIAL: 'Special', OVA: 'OVA', ONA: 'ONA', MUSIC: 'Music video' };

/** Anime AniList found that opex can't tie to a TMDB title: can't be added, so they link out. */
function AnilistGroup({ results }: { results: AnimeSearchResult[] }) {
  return (
    <section data-testid="anilist-results">
      <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-fg-2">Also on AniList</h2>
      <ul className="grid grid-cols-1 gap-1 lg:grid-cols-2">
        {results.map((a) => (
          <li key={a.anilistId}>
            <a
              href={safeHref(a.url)}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="anilist-result"
              aria-label={`${a.title}${a.year ? `, ${a.year}` : ''}, on AniList (opens in a new tab)`}
              className="flex items-center gap-3 rounded-md p-2 hover:bg-bg-2"
            >
              <TmdbPoster url={a.posterUrl} title={a.title} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{a.title}</p>
                <p className="truncate text-sm text-fg-2">
                  {[a.format ? (FORMAT[a.format] ?? a.format) : null, a.year, a.episodes && a.format !== 'MOVIE' ? `${a.episodes} episodes` : null].filter(Boolean).join(' · ')}
                </p>
                {a.altTitle ? <p className="truncate text-xs text-fg-2">{a.altTitle}</p> : null}
              </div>
              <ExternalLink className="size-4 shrink-0 text-fg-2" aria-hidden />
            </a>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-2xs text-fg-3">Not on TMDB under this name, so these can’t be added to your Watchlist.</p>
    </section>
  );
}


function PeopleGroup({ people, count, onAll }: { people: PersonSummary[]; count: number; onAll?: () => void }) {
  return (
    <section>
      <GroupHeading title="People" count={count} onAll={onAll} />
      <ul className="grid grid-cols-1 gap-1 lg:grid-cols-2">
        {(onAll ? people.slice(0, ALL_CAP) : people).map((p) => (
          <li key={p.id}>
            <Link to="/person/$id" params={{ id: String(p.id) }} data-testid="search-result" className="flex items-center gap-3 rounded-md p-2 hover:bg-bg-2">
              <Artwork
                image={p.profile}
                alt=""
                aspect="square"
                sizes="48px"
                width={160}
                widths={[160, 240]}
                className="w-12 shrink-0 !rounded-pill"
                fallback={<span className="font-semibold text-fg-2">{p.name.slice(0, 1)}</span>}
              />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{p.name}</p>
                <p className="truncate text-sm text-fg-2">{p.knownFor ?? 'Person'}</p>
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function RecentList({ items, onPick, onRemove, onClear }: { items: string[]; onPick: (q: string) => void; onRemove: (q: string) => void; onClear: () => void }) {
  if (items.length === 0)
    return (
      <EmptyState icon={<SearchIcon />} title="Search your library">
        Find films, shows, episodes and the people in them. Typos are fine.
      </EmptyState>
    );
  return (
    <section>
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-fg-2">Recent searches</h2>
        <button type="button" onClick={onClear} className="text-sm font-medium text-fg-2 hover:text-fg-0">
          Clear
        </button>
      </div>
      <ul className="flex flex-col">
        {items.map((q) => (
          <li key={q} className="flex items-center gap-1">
            <button type="button" onClick={() => onPick(q)} className="flex h-12 flex-1 items-center gap-3 rounded-md px-2 text-left hover:bg-bg-2">
              <Clock className="size-4 text-fg-2" aria-hidden />
              <span className="truncate">{q}</span>
            </button>
            <button type="button" aria-label={`Remove “${q}” from recent searches`} onClick={() => onRemove(q)} className="grid size-10 place-items-center rounded-pill text-fg-2 hover:bg-bg-2 hover:text-fg-0">
              <X className="size-4" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ResultsSkeleton() {
  return (
    <ul className="flex flex-col gap-2" aria-busy="true" aria-label="Searching">
      {Array.from({ length: 6 }, (_, i) => (
        <li key={i} className="flex items-center gap-3 p-2">
          <Skeleton className="aspect-[2/3] w-12" />
          <div className="flex-1">
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="mt-2 h-3 w-1/4" />
          </div>
        </li>
      ))}
    </ul>
  );
}
