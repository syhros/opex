import * as Tabs from '@radix-ui/react-tabs';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { ArrowUpDown, Bookmark, Film, ListVideo, Plus, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { plural } from '@/lib/format';
import { useDocumentTitle } from '@/lib/hooks';
import type { WantedEntry } from '@opex/shared';
import { useToggleWanted, useWanted } from '@/queries/discover';
import { useCreatePlaylist, usePlaylists, useRemoveFromWatchlist, useWatchlist } from '@/queries/lists';
import type { WatchlistFilter } from '@/router';
import { Artwork, TitleFallback } from '@/components/media/Artwork';
import { POSTER_SIZES, PosterCard, PosterSkeleton } from '@/components/media/Cards';
import { PlaylistWideCard } from '@/components/media/Playlist';
import { Button } from '@/components/ui/Button';
import { Chip, Field } from '@/components/ui/Controls';
import { Dialog } from '@/components/ui/Sheet';
import { DropdownContent, DropdownLabel, DropdownMenu, DropdownRadioGroup, DropdownRadioItem, DropdownTrigger } from '@/components/ui/Menu';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/States';
import { toast } from '@/lib/toast';
import { PageHeader } from '@/components/shell/PageHeader';

type ListsSearch = { tab?: 'watchlist' | 'playlists'; filter?: WatchlistFilter; sort?: 'added' | 'title' | 'release' };

const FILTERS: { id: WatchlistFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'films', label: 'Films' },
  { id: 'tv', label: 'TV' },
  { id: 'notstarted', label: 'Not started' },
  { id: 'inprogress', label: 'In progress' },
];

const SORTS = { added: 'Date added', title: 'Title', release: 'Release date' } as const;

const GRID = 'grid grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 2xl:grid-cols-8';

export function ListsPage() {
  const search = useSearch({ strict: false }) as ListsSearch;
  const heading = (search.tab ?? 'watchlist') === 'playlists' ? 'Playlists' : 'Watchlist';
  useDocumentTitle(heading);
  const navigate = useNavigate();
  const tab = search.tab ?? 'watchlist';
  const set = (patch: Partial<ListsSearch>) => void navigate({ to: '/lists', search: { ...search, ...patch }, replace: true });
  const tabCls =
    'relative h-11 px-1 text-md font-semibold text-fg-2 transition-colors data-[state=active]:text-fg-0 after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:rounded-pill data-[state=active]:after:bg-accent';
  return (
    <div className="page-x pt-[calc(var(--safe-top)+1.25rem)] lg:pt-8">
      <PageHeader title={heading} className="mb-3" />
      <Tabs.Root value={tab} onValueChange={(v) => set({ tab: v as 'watchlist' | 'playlists' })}>
        <Tabs.List className="mb-5 flex gap-6 border-b border-line-1" aria-label="Lists">
          <Tabs.Trigger value="watchlist" className={tabCls}>
            Watchlist
          </Tabs.Trigger>
          <Tabs.Trigger value="playlists" className={tabCls}>
            Playlists
          </Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="watchlist" className="outline-none">
          <WatchlistTab filter={search.filter ?? 'all'} sort={search.sort ?? 'added'} onChange={set} />
        </Tabs.Content>
        <Tabs.Content value="playlists" className="outline-none">
          <PlaylistsTab />
        </Tabs.Content>
      </Tabs.Root>
    </div>
  );
}

function WatchlistTab({ filter, sort, onChange }: { filter: WatchlistFilter; sort: 'added' | 'title' | 'release'; onChange: (p: Partial<ListsSearch>) => void }) {
  const q = useWatchlist(filter, sort);
  const remove = useRemoveFromWatchlist();
  const [editing, setEditing] = useState(false);
  const toggleWanted = useToggleWanted();
  // Selection is by card key (`i<serverId>-<itemId>` for library titles, a friend's or this server's; `w<kind><tmdbId>` for wanted ones).
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const entries = q.data ?? [];
  const wantedQ = useWanted();
  // Watchlist titles you don't have yet sit in the same grid, as the same cards.
  const wanted = (wantedQ.data ?? []).filter((w) => !w.inLibraryItemId && (filter === 'all' || filter === 'notstarted' || (filter === 'films' ? w.kind === 'movie' : filter === 'tv' ? w.kind === 'show' : false)));
  type Cell = { key: string; added: string; title: string; year: number | null; lib?: (typeof entries)[number]; wanted?: (typeof wanted)[number] };
  const cells: Cell[] = [
    ...entries.map((e) => ({ key: `i${e.item.remote?.serverId ?? ''}-${e.item.id}`, added: e.addedAt, title: e.item.sortTitle ?? e.item.title, year: e.item.year, lib: e })),
    ...wanted.map((w) => ({ key: `w${w.kind}${w.tmdbId}`, added: w.addedAt, title: w.title, year: w.year, wanted: w })),
  ];
  // Library entries arrive sorted by the server; merge the wanted ones in the same order.
  if (wanted.length) {
    const key = (c: Cell) => c.title.replace(/^(the|a|an) /i, '').toLowerCase();
    if (sort === 'title') cells.sort((a, b) => key(a).localeCompare(key(b)));
    else if (sort === 'release') cells.sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
    else cells.sort((a, b) => b.added.localeCompare(a.added));
  }
  // Nothing saved at all: no filters or sort to show, just how to add something.
  const empty = filter === 'all' && !q.isPending && !wantedQ.isPending && cells.length === 0;
  const toggle = (id: string) =>
    setSelected((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  return (
    <div>
      {/* One row on a phone too: the chips scroll (with a fade), and sort is a menu beside them. */}
      <div className={cn('mb-5 flex items-center gap-2', empty && 'hidden')}>
        <div className="no-scrollbar fade-right -ml-4 flex min-w-0 flex-1 gap-2 overflow-x-auto pl-4 sm:ml-0 sm:pl-0" role="group" aria-label="Filter watchlist">
          {FILTERS.map((f) => (
            <Chip key={f.id} data-testid={`watchlist-filter-${f.id}`} active={filter === f.id} onClick={() => onChange({ filter: f.id === 'all' ? undefined : f.id })}>
              {f.label}
            </Chip>
          ))}
        </div>
        <DropdownMenu>
          <DropdownTrigger asChild>
            <Button size="sm" variant="secondary" className="shrink-0 max-sm:px-2.5" data-testid="watchlist-sort" aria-label={`Sort watchlist by ${SORTS[sort].toLowerCase()}`} icon={<ArrowUpDown className="size-4" />}>
              <span className="max-sm:sr-only">{SORTS[sort]}</span>
            </Button>
          </DropdownTrigger>
          <DropdownContent align="end">
            <DropdownLabel>Sort by</DropdownLabel>
            <DropdownRadioGroup value={sort} onValueChange={(v) => onChange({ sort: v as 'added' | 'title' | 'release' })}>
              {Object.entries(SORTS).map(([k, label]) => (
                <DropdownRadioItem key={k} value={k}>
                  {label}
                </DropdownRadioItem>
              ))}
            </DropdownRadioGroup>
          </DropdownContent>
        </DropdownMenu>
        {cells.length > 0 ? (
          <Button
            size="sm"
            className="shrink-0"
            variant={editing ? 'primary' : 'secondary'}
            onClick={() => {
              setEditing((e) => !e);
              setSelected(new Set());
            }}
          >
            {editing ? 'Done' : 'Edit'}
          </Button>
        ) : null}
      </div>
      {editing ? (
        <div className="glass sticky top-[calc(var(--safe-top)+0.5rem)] z-20 mb-4 flex items-center justify-between gap-3 rounded-lg border border-line-2 bg-glass-strong px-4 py-2 lg:top-[calc(var(--topnav-h)+0.5rem)]">
          <span className="text-sm text-fg-1">{selected.size ? `${selected.size} selected` : 'Tap titles to select'}</span>
          <Button
            size="sm"
            variant="danger"
            disabled={selected.size === 0}
            icon={<Trash2 className="size-4" />}
            onClick={() => {
              const picked = cells.filter((c) => selected.has(c.key));
              const items = picked.flatMap((c) => (c.lib ? [c.lib.item] : []));
              const onError = (e: unknown) => toast({ title: 'Couldn’t remove', description: errorMessage(e), variant: 'error' });
              if (items.length) remove.mutate(items, { onError });
              for (const c of picked) if (c.wanted) toggleWanted.mutate({ add: false, input: { kind: c.wanted.kind, tmdbId: c.wanted.tmdbId, title: c.wanted.title } }, { onError });
              toast({ title: `Removed ${plural(picked.length, 'title')} from your Watchlist` });
              setSelected(new Set());
              setEditing(false);
            }}
          >
            Remove
          </Button>
        </div>
      ) : null}
      {q.isPending ? (
        <div className={GRID}>
          {Array.from({ length: 12 }, (_, i) => (
            <PosterSkeleton key={i} />
          ))}
        </div>
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : cells.length === 0 ? (
        <EmptyState
          icon={<Bookmark />}
          title={filter === 'all' ? 'Your Watchlist is empty' : 'Nothing matches this filter'}
          action={
            filter === 'all' ? (
              <Link to="/library" className="inline-flex h-10 items-center gap-2 rounded-pill bg-accent px-5 text-sm font-semibold text-accent-fg hover:brightness-110" data-testid="watchlist-browse">
                <Film className="size-4" /> Browse the library
              </Link>
            ) : null
          }
        >
          {filter === 'all'
            ? 'Use the bookmark button on a film or show’s page, or long-press a poster and choose “Add to Watchlist”, to save it for later.'
            : 'Try another filter.'}
        </EmptyState>
      ) : (
        <div data-testid="watchlist-grid" className={GRID}>
          {cells.map((c) => {
            if (!editing) return c.wanted ? <WantedCard key={c.key} w={c.wanted} /> : <PosterCard key={c.key} item={c.lib!.item} finished={c.lib!.finished} />;
            const on = selected.has(c.key);
            const title = c.lib?.item.title ?? c.wanted!.title;
            return (
              <button
                key={c.key}
                type="button"
                aria-pressed={on}
                onClick={() => toggle(c.key)}
                className={cn('relative rounded-md text-left', on && 'ring-2 ring-accent ring-offset-2 ring-offset-bg-0')}
              >
                {c.lib ? (
                  <Artwork image={c.lib.item.poster} alt="" aspect="poster" sizes={POSTER_SIZES} className={cn(c.lib.finished && 'opacity-55')} fallback={<TitleFallback title={title} year={c.lib.item.year} />} />
                ) : (
                  <WantedPoster w={c.wanted!} />
                )}
                <span className="mt-2 block truncate px-0.5 text-sm font-medium">{title}</span>
                <span
                  className={cn('absolute top-2 right-2 grid size-7 place-items-center rounded-pill border-2 border-white text-xs font-bold', on ? 'bg-accent text-accent-fg' : 'bg-black/40')}
                  aria-hidden
                >
                  {on ? '✓' : ''}
                </span>
                <span className="sr-only">Select {title}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * A watchlist title that isn't in a library: the same poster card, badged "Not in library"
 * (where library cards show "New"). Opens its info page; remove it there or with Edit.
 */
function WantedCard({ w }: { w: WantedEntry }) {
  return (
    <div data-testid="wanted-card" className="group no-callout relative min-w-0">
      <Link
        to="/title/$kind/$tmdbId"
        params={{ kind: w.kind, tmdbId: String(w.tmdbId) }}
        aria-label={`${w.title}${w.year ? `, ${w.year}` : ''}, not in your library`}
        className="block rounded-md ring-line-2 transition-transform duration-[var(--dur-base)] ease-out group-hover:ring-1 lg:group-hover:scale-[1.02]"
      >
        <WantedPoster w={w} />
      </Link>
      <div className="mt-2 min-w-0 px-0.5">
        <p className="truncate text-sm font-medium text-fg-0">{w.title}</p>
        <p className="truncate text-xs text-fg-2">{[w.kind === 'movie' ? null : 'TV', w.year].filter(Boolean).join(' · ')}</p>
      </div>
    </div>
  );
}

function WantedPoster({ w }: { w: WantedEntry }) {
  return (
    <div className="relative aspect-[2/3] overflow-hidden rounded-md bg-bg-2 shadow-card">
      {w.posterUrl ? (
        <img src={w.posterUrl} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" className="size-full object-cover" />
      ) : (
        <TitleFallback title={w.title} year={w.year} />
      )}
      <span className="glass absolute top-2 left-2 rounded-xs border border-line-2 px-1.5 py-0.5 text-2xs font-semibold uppercase tracking-wider text-fg-0">Not in library</span>
    </div>
  );
}

/** Wide cards like Home's, a bit larger: three across on desktop. */
const PLAYLIST_GRID = 'grid grid-cols-1 gap-x-4 gap-y-7 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4';

function PlaylistsTab() {
  const q = usePlaylists();
  const [open, setOpen] = useState(false);
  return (
    <div>
      <div className="mb-5 flex justify-end">
        <Button data-testid="new-playlist" variant="primary" size="sm" icon={<Plus className="size-4" />} onClick={() => setOpen(true)}>
          New playlist
        </Button>
      </div>
      {q.isPending ? (
        <div className={PLAYLIST_GRID}>
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i}>
              <Skeleton className="aspect-video" />
              <Skeleton className="mt-3 h-4 w-2/3" />
              <Skeleton className="mt-1.5 h-3.5 w-1/2" />
            </div>
          ))}
        </div>
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (q.data ?? []).length === 0 ? (
        <EmptyState icon={<ListVideo />} title="No playlists yet">
          Mix films, whole seasons and single episodes in any order, then play them straight through.
        </EmptyState>
      ) : (
        <div className={PLAYLIST_GRID} data-testid="playlist-grid">
          {q.data!.map((p) => (
            <PlaylistWideCard key={p.id} playlist={p} large />
          ))}
        </div>
      )}
      <NewPlaylistDialog open={open} onOpenChange={setOpen} />
    </div>
  );
}

export function NewPlaylistDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const create = useCreatePlaylist();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate(
      { name: name.trim(), description: description.trim() || null },
      {
        onSuccess: (pl) => {
          onOpenChange(false);
          setName('');
          setDescription('');
          if (pl && typeof pl === 'object' && 'id' in pl) void navigate({ to: '/playlist/$id', params: { id: String(pl.id) } });
        },
      },
    );
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="New playlist">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Name" htmlFor="pl-name">
          <input id="pl-name" autoFocus className="field" required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} placeholder="Weekend marathon" />
        </Field>
        <Field label="Description (optional)" htmlFor="pl-desc">
          <textarea id="pl-desc" className="field min-h-20" maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        {create.isError ? (
          <p role="alert" className="text-sm text-danger">
            {errorMessage(create.error)}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="submit" variant="primary" loading={create.isPending} disabled={!name.trim()}>
            Create
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
