import {
  DndContext,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type Modifier,
} from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useNavigate, useParams } from '@tanstack/react-router';
import { BackButton } from '@/components/shell/BackButton';
import {
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Check,
  CircleCheck,
  GripVertical,
  Image as ImageIcon,
  ListVideo,
  MoreHorizontal,
  Play,
  Plus,
  Search,
  Pencil,
  Shuffle,
  Split,
  Trash2,
  Type,
  Upload,
} from 'lucide-react';
import type { ItemSummary, PlaylistDetail, PlaylistEntryDto } from '@opex/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { errorMessage } from '@/lib/api';
import { blurhashToDataUrl } from '@/lib/blurhash';
import { imageSrcSet, imageUrl } from '@/lib/images';
import { cn } from '@/lib/cn';
import { chipClass } from '@/components/ui/Controls';
import { episodeCode, formatDuration, itemSubtitle, plural, seasonLabel } from '@/lib/format';
import { useDebounced, useDocumentTitle, useImageOk } from '@/lib/hooks';
import { entryFirstItemId, moveId, queueIndexForEntry } from '@/lib/reorder';
import { useEpisodes, useSearch as useSearchQuery, useSeasons } from '@/queries/items';
import {
  useAddToPlaylist,
  useClearPlaylistArt,
  useDeletePlaylist,
  usePatchEntry,
  usePlaylist,
  useSplitEntry,
  useRemoveEntries,
  useReorderPlaylist,
  useSetPlaylistArt,
  useSetPlaylistWatched,
  useTmdbArtwork,
  useUpdatePlaylist,
  useUploadCover,
  useUploadPlaylistLogo,
} from '@/queries/lists';
import { useDiscover } from '@/queries/discover';
import { DropdownContent, DropdownItem, DropdownMenu, DropdownSeparator, DropdownTrigger } from '@/components/ui/Menu';
import { Artwork } from '@/components/media/Artwork';
import { ProgressBar, WatchedTick } from '@/components/media/Bits';
import { Button, IconButton, Spinner } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Sheet';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/States';
import { toast } from '@/lib/toast';

const restrictToVerticalAxis: Modifier = ({ transform }) => ({ ...transform, x: 0 });

export function PlaylistPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const playlistId = Number(id);
  const q = usePlaylist(playlistId);
  useDocumentTitle(q.data?.name ?? 'Playlist');
  if (q.isPending) return <PlaylistSkeleton />;
  if (q.isError)
    return (
      <div className="page-x pt-[calc(var(--safe-top)+2rem)] lg:pt-10">
        <h1 className="sr-only">Playlist</h1>
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </div>
    );
  return <Playlist playlist={q.data} />;
}

function Playlist({ playlist }: { playlist: PlaylistDetail }) {
  const navigate = useNavigate();
  const reorder = useReorderPlaylist(playlist.id);
  const logo = useImageOk(playlist.logo ? imageUrl(playlist.logo.id, 640, 'webp') : null);
  const removeEntries = useRemoveEntries(playlist.id);
  const update = useUpdatePlaylist(playlist.id);
  const del = useDeletePlaylist();
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [localIds, setLocalIds] = useState<number[] | null>(null);
  const [name, setName] = useState(playlist.name);
  const [description, setDescription] = useState(playlist.description ?? '');
  const [addOpen, setAddOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!editing) {
      setName(playlist.name);
      setDescription(playlist.description ?? '');
    }
  }, [playlist.name, playlist.description, editing]);

  const byId = useMemo(() => new Map(playlist.entries.map((e) => [e.id, e])), [playlist.entries]);
  const serverIds = useMemo(() => playlist.entries.map((e) => e.id), [playlist.entries]);
  const ids = localIds && localIds.length === serverIds.length && localIds.every((i) => byId.has(i)) ? localIds : serverIds;
  const entries = ids.map((i) => byId.get(i)!).filter(Boolean);

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 120, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const onDragEnd = (e: DragEndEvent) => {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const next = moveId(ids, Number(active.id), Number(over.id));
    setLocalIds(next);
    reorder.mutate(next, {
      onError: (err) => {
        setLocalIds(null);
        toast({ title: 'Couldn’t save the new order', description: errorMessage(err), variant: 'error' });
      },
      onSuccess: () => setLocalIds(null),
    });
  };

  const playFrom = (entryIndex: number, shuffle?: boolean) => {
    const entry = entries[entryIndex];
    if (!entry) return;
    void navigate({
      to: '/watch/$itemId',
      params: { itemId: String(entryFirstItemId(entry)) },
      search: { playlist: playlist.id, index: shuffle ? undefined : queueIndexForEntry(entries, entryIndex), shuffle: shuffle ? Math.floor(Math.random() * 1e9) : undefined },
    });
  };

  const saveMeta = () => {
    const patch: { name?: string; description?: string | null } = {};
    if (name.trim() && name.trim() !== playlist.name) patch.name = name.trim();
    if ((description.trim() || null) !== (playlist.description || null)) patch.description = description.trim() || null;
    if (Object.keys(patch).length) update.mutate(patch, { onError: (err) => toast({ title: 'Couldn’t save', description: errorMessage(err), variant: 'error' }) });
  };

  const done = playlist.totalRuntimeS - playlist.remainingS;
  const next = playlist.next;
  const hero = playlist.hero;
  const heroPlaceholder = hero ? blurhashToDataUrl(hero.blurhash) : null;

  return (
    <div className="relative lg:-mt-[var(--topnav-h)]">
      <BackButton />
      {/* Full-bleed background: the playlist's own, else what Resume plays next. */}
      <div className="absolute inset-x-0 top-0 -z-0 h-[58vh] max-h-[44rem] min-h-[22rem] overflow-hidden lg:h-[72vh]" aria-hidden>
        <div
          className="hero-art absolute inset-0 bg-bg-2"
          style={heroPlaceholder ? { backgroundImage: `url(${heroPlaceholder})`, backgroundSize: 'cover', backgroundPosition: 'center' } : undefined}
        >
          {hero ? (
            <img
              data-testid="playlist-hero"
              src={imageUrl(hero.id, 1280)}
              srcSet={imageSrcSet(hero.id, [640, 960, 1280, 1920])}
              sizes="100vw"
              alt=""
              fetchPriority="high"
              className="size-full object-cover object-top"
            />
          ) : null}
        </div>
        <div className="hero-scrim absolute inset-0" />
        <div className="hero-fade absolute inset-x-0 bottom-0 h-[60%]" />
      </div>

      <header className="page-x relative pt-[calc(var(--safe-top)+24vh)] lg:pt-[30vh]">
        <div className="max-w-3xl">
          <p className="text-xs font-semibold uppercase tracking-wider text-fg-1 drop-shadow">Playlist</p>
          {editing ? (
            <PlaylistArtControls playlist={playlist} />
          ) : null}
          {editing ? (
            <div className="mt-1 flex flex-col gap-2">
              <label className="sr-only" htmlFor="pl-edit-name">
                Name
              </label>
              <input id="pl-edit-name" className="field text-xl font-bold" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} onBlur={saveMeta} />
              <label className="sr-only" htmlFor="pl-edit-desc">
                Description
              </label>
              <textarea
                id="pl-edit-desc"
                className="field min-h-16 text-sm"
                placeholder="Add a description"
                value={description}
                maxLength={2000}
                onChange={(e) => setDescription(e.target.value)}
                onBlur={saveMeta}
              />
              <h1 className="sr-only">{playlist.name}</h1>
            </div>
          ) : (
            <>
              {playlist.logo && logo.ok ? (
                <h1 className="mt-2 mb-1">
                  <img
                    data-testid="playlist-logo"
                    src={imageUrl(playlist.logo.id, 640, 'webp')}
                    onError={logo.onError}
                    alt={playlist.name}
                    width={playlist.logo.width ?? 640}
                    height={playlist.logo.height ?? 240}
                    className="h-auto max-h-28 w-auto max-w-[80%] object-contain object-left drop-shadow-[0_2px_16px_rgba(0,0,0,0.6)] lg:max-h-36"
                  />
                </h1>
              ) : (
                <h1 className="mt-1 text-3xl font-bold tracking-tight drop-shadow lg:text-5xl">{playlist.name}</h1>
              )}
              {playlist.description ? <p className="mt-2 max-w-2xl text-base text-fg-1">{playlist.description}</p> : null}
            </>
          )}
          <p className="mt-2 text-sm text-fg-1">
            {[
              plural(playlist.itemCount, 'item'),
              playlist.watchedCount ? `${playlist.watchedCount} watched` : null,
              playlist.totalRuntimeS ? formatDuration(playlist.totalRuntimeS) : null,
              done > 0 && playlist.remainingS > 0 ? `${formatDuration(playlist.remainingS)} left` : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {next && (next.started || playlist.watchedCount > 0) ? (
              <Button
                data-testid="playlist-resume"
                variant="primary"
                icon={<Play className="size-4 fill-current" />}
                onClick={() => void navigate({ to: '/watch/$itemId', params: { itemId: String(next.item.id) }, search: { playlist: playlist.id } })}
              >
                {next.started ? 'Resume' : 'Play next'}
                <span className="font-normal opacity-80">· {nextLabel(next)}</span>
              </Button>
            ) : null}
            <Button
              data-testid="playlist-play"
              variant={next && (next.started || playlist.watchedCount > 0) ? 'secondary' : 'primary'}
              icon={<Play className="size-4 fill-current" />}
              disabled={entries.length === 0}
              onClick={() => playFrom(0)}
            >
              {next && (next.started || playlist.watchedCount > 0) ? 'From the start' : 'Play'}
            </Button>
            <Button data-testid="playlist-shuffle" icon={<Shuffle className="size-4" />} disabled={entries.length === 0} onClick={() => playFrom(0, true)}>
              Shuffle
            </Button>
            <Button
              data-testid="playlist-edit"
              variant={editing ? 'primary' : undefined}
              icon={editing ? <Check className="size-4" /> : <Pencil className="size-4" />}
              onClick={() => {
                if (editing) saveMeta();
                setEditing((v) => !v);
                setSelected(new Set());
              }}
            >
              {editing ? 'Done' : 'Edit'}
            </Button>
          </div>
        </div>
      </header>

      <div className="page-x relative">
      <div className="mt-8 flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Up next in this playlist</h2>
        <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setAddOpen(true)}>
          Add items
        </Button>
      </div>

      {editing ? (
        <div className="glass sticky top-[calc(var(--safe-top)+0.5rem)] z-20 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line-2 bg-glass-strong px-4 py-2 lg:top-[calc(var(--topnav-h)+0.5rem)]">
          <span className="text-sm text-fg-1">{selected.size ? `${selected.size} selected` : 'Select entries to remove, drag ⠿ to reorder'}</span>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="danger"
              disabled={selected.size === 0}
              icon={<Trash2 className="size-4" />}
              onClick={() => {
                const list = [...selected];
                removeEntries.mutate(list, { onError: (err) => toast({ title: 'Couldn’t remove', description: errorMessage(err), variant: 'error' }) });
                setSelected(new Set());
              }}
            >
              Remove
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(true)}>
              Delete playlist
            </Button>
          </div>
        </div>
      ) : null}

      {entries.length === 0 ? (
        <EmptyState
          icon={<ListVideo />}
          title="This playlist is empty"
          action={
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setAddOpen(true)}>
              Add items
            </Button>
          }
        >
          Add films, whole seasons or single episodes from search, or with “Add to playlist” anywhere in opex.
        </EmptyState>
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd} modifiers={[restrictToVerticalAxis]}>
          <SortableContext items={ids} strategy={verticalListSortingStrategy}>
            <ol className="mt-3 flex flex-col" aria-label="Playlist entries">
              {entries.map((entry, i) => (
                <SortableEntry
                  key={entry.id}
                  entry={entry}
                  index={i}
                  playlistId={playlist.id}
                  progress={playlist.progress}
                  upTo={entries.slice(0, i + 1).map((x) => x.id)}
                  editing={editing}
                  selected={selected.has(entry.id)}
                  onToggleSelect={() =>
                    setSelected((prev) => {
                      const n = new Set(prev);
                      if (n.has(entry.id)) n.delete(entry.id);
                      else n.add(entry.id);
                      return n;
                    })
                  }
                  onPlay={() => playFrom(i)}
                />
              ))}
            </ol>
          </SortableContext>
        </DndContext>
      )}
      <div className="pb-10" />
      </div>

      <AddItemsDialog open={addOpen} onOpenChange={setAddOpen} playlistId={playlist.id} />
      <Dialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="Delete this playlist?"
        description={`“${playlist.name}” will be deleted. Your media isn’t affected.`}
        footer={
          <div className="flex justify-end gap-2">
            <Button onClick={() => setConfirmDelete(false)}>Cancel</Button>
            <Button
              variant="danger"
              loading={del.isPending}
              onClick={() =>
                del.mutate(playlist.id, {
                  onSuccess: () => {
                    toast({ title: 'Playlist deleted' });
                    void navigate({ to: '/lists', search: { tab: 'playlists' } });
                  },
                  onError: (err) => toast({ title: 'Couldn’t delete', description: errorMessage(err), variant: 'error' }),
                })
              }
            >
              Delete
            </Button>
          </div>
        }
      >
        <span />
      </Dialog>
    </div>
  );
}

function entrySubtitle(entry: PlaylistEntryDto): string {
  const it = entry.item;
  if (it.kind === 'season') return [it.showTitle, seasonLabel(it.seasonNumber ?? 0), plural(entry.episodes.length || it.episodeCount || 0, 'episode')].filter(Boolean).join(' · ');
  if (it.kind === 'show') return ['TV', plural(entry.episodes.length || it.episodeCount || 0, 'episode')].join(' · ');
  if (it.kind === 'episode') return [it.showTitle, episodeCode(it.seasonNumber, it.episodeNumber, it.episodeEnd)].filter(Boolean).join(' · ');
  return [it.year, 'Film'].filter(Boolean).join(' · ');
}

function SortableEntry({
  entry,
  index,
  playlistId,
  progress: pl,
  upTo,
  editing,
  selected,
  onToggleSelect,
  onPlay,
}: {
  entry: PlaylistEntryDto;
  index: number;
  playlistId: number;
  /** The playlist's own progress by item id. */
  progress: PlaylistDetail['progress'];
  /** This entry and every one before it (for "watched up to here"). */
  upTo: number[];
  editing: boolean;
  selected: boolean;
  onToggleSelect: () => void;
  onPlay: () => void;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: entry.id, disabled: !editing });
  const patch = usePatchEntry(playlistId);
  const split = useSplitEntry(playlistId);
  const markWatched = useSetPlaylistWatched(playlistId);
  const removeEntries = useRemoveEntries(playlistId);
  const it = entry.item;
  const onErr = (e: unknown) => toast({ title: 'Couldn’t update the playlist', description: errorMessage(e), variant: 'error' });
  const isGroup = it.kind === 'season' || it.kind === 'show';
  const progress = entry.runtimeS > 0 ? 1 - entry.remainingS / entry.runtimeS : 0;
  const watched = entry.runtimeS > 0 && entry.remainingS <= 0;
  const image = it.kind === 'episode' ? (it.still ?? it.backdrop) : (it.poster ?? it.backdrop);
  const landscape = it.kind === 'episode';

  return (
    <li
      ref={setNodeRef}
      data-testid="playlist-entry"
      data-entry-id={entry.id}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn('relative rounded-md', isDragging && 'z-10 bg-bg-2 shadow-pop')}
    >
      <div className="group flex items-center gap-2 py-2 sm:gap-3">
        {editing ? (
          <input
            type="checkbox"
            checked={selected}
            onChange={onToggleSelect}
            aria-label={`Select ${it.title}`}
            className="size-5 shrink-0 accent-[var(--accent)]"
          />
        ) : (
          <span className="tabular w-6 shrink-0 text-center text-sm text-fg-2">{index + 1}</span>
        )}
        <button type="button" onClick={editing ? onToggleSelect : onPlay} className="flex min-w-0 flex-1 items-center gap-3 rounded-md pr-3 text-left hover:bg-bg-2/60" aria-label={editing ? `Select ${it.title}` : `Play ${it.title}`}>
          <div className={cn('relative shrink-0', landscape ? 'w-24 sm:w-32' : 'w-12 sm:w-14')}>
            <Artwork image={image} alt="" aspect={landscape ? 'landscape' : 'poster'} sizes={landscape ? '128px' : '56px'} width={landscape ? 240 : 160} widths={[160, 240, 320]} />
            {!editing ? (
              <span className="absolute inset-0 grid place-items-center rounded-md bg-black/40 opacity-0 transition-opacity group-hover:opacity-100">
                <Play className="size-4 fill-white text-white" />
              </span>
            ) : null}
            {watched ? <WatchedTick className="absolute top-1 right-1 size-5" /> : null}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium">{it.kind === 'season' ? (it.showTitle ?? it.title) : it.title}</p>
            <p className="truncate text-sm text-fg-2">{entrySubtitle(entry)}</p>
            {progress > 0.01 && !watched ? <ProgressBar value={progress} className="mt-1.5 max-w-40 bg-bg-4" /> : null}
          </div>
          <span className="tabular hidden shrink-0 text-sm text-fg-2 sm:block">{entry.runtimeS ? formatDuration(entry.runtimeS) : ''}</span>
        </button>
        {isGroup ? (
          <IconButton
            label={entry.collapsed ? 'Show episodes' : 'Collapse to one block'}
            size="sm"
            aria-expanded={!entry.collapsed}
            onClick={() => patch.mutate({ entryId: entry.id, collapsed: !entry.collapsed })}
          >
            <ChevronDown className={cn('size-4 transition-transform', !entry.collapsed && 'rotate-180')} />
          </IconButton>
        ) : null}
        {editing ? (
          // Reordering is an Edit-mode action.
          <button
            type="button"
            ref={setActivatorNodeRef}
            data-testid="drag-handle"
            aria-label={`Reorder ${it.title}`}
            className="grid size-11 shrink-0 cursor-grab touch-none place-items-center rounded-md text-fg-2 hover:bg-bg-3 hover:text-fg-0 active:cursor-grabbing"
            {...attributes}
            {...listeners}
          >
            <GripVertical className="size-5" />
          </button>
        ) : (
          <DropdownMenu>
            <DropdownTrigger asChild>
              <IconButton label={`More for ${it.title}`} size="sm" data-testid="entry-menu">
                <MoreHorizontal className="size-5" />
              </IconButton>
            </DropdownTrigger>
            <DropdownContent align="end">
              <DropdownItem
                icon={watched ? <CircleCheck /> : <Check />}
                onSelect={() => markWatched.mutate({ entryIds: [entry.id], watched: !watched }, { onError: onErr })}
              >
                {watched ? 'Mark as unwatched' : 'Mark as watched'}
              </DropdownItem>
              {progress > 0.01 && !watched ? (
                // Partly watched: start it again from the beginning without marking it watched first.
                <DropdownItem
                  icon={<CircleCheck />}
                  onSelect={() => markWatched.mutate({ entryIds: [entry.id], watched: false }, { onError: onErr })}
                >
                  Mark as unwatched
                </DropdownItem>
              ) : null}
              {index > 0 ? (
                <DropdownItem
                  icon={<CheckCheck />}
                  onSelect={() =>
                    markWatched.mutate(
                      { entryIds: upTo, watched: true },
                      { onSuccess: () => toast({ title: 'Marked as watched up to here' }), onError: onErr },
                    )
                  }
                >
                  Watched up to here
                </DropdownItem>
              ) : null}
              {isGroup ? (
                <DropdownItem
                  icon={<Split />}
                  onSelect={() =>
                    split.mutate(entry.id, {
                      onSuccess: () => toast({ title: 'Split into episodes', description: 'Use Edit to put them in any order.' }),
                      onError: onErr,
                    })
                  }
                >
                  Split into episodes
                </DropdownItem>
              ) : null}
              <DropdownSeparator />
              <DropdownItem
                icon={<Trash2 />}
                onSelect={() =>
                  removeEntries.mutate([entry.id], {
                    onSuccess: () => toast({ title: `Removed ${it.kind === 'season' ? (it.showTitle ?? it.title) : it.title}` }),
                    onError: onErr,
                  })
                }
              >
                Remove from playlist
              </DropdownItem>
            </DropdownContent>
          </DropdownMenu>
        )}
      </div>
      {isGroup && !entry.collapsed && entry.episodes.length ? (
        <ul className="mb-2 ml-8 border-l border-line-2 pl-3 sm:ml-10">
          {entry.episodes.map((ep) => (
            <EpisodeLine
              key={ep.id}
              ep={ep}
              watched={!!pl[ep.id]?.watched}
              onToggle={() => markWatched.mutate({ itemIds: [ep.id], watched: !pl[ep.id]?.watched }, { onError: onErr })}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

function EpisodeLine({ ep, watched, onToggle }: { ep: ItemSummary; watched: boolean; onToggle: () => void }) {
  return (
    <li className="flex items-center gap-2 py-1 text-sm">
      <span className="tabular w-14 shrink-0 text-fg-2">{episodeCode(ep.seasonNumber, ep.episodeNumber)}</span>
      <span className={cn('min-w-0 flex-1 truncate', watched && 'text-fg-2')}>{ep.title}</span>
      {ep.runtimeMin ? <span className="tabular text-xs text-fg-2">{ep.runtimeMin}m</span> : null}
      <button
        type="button"
        onClick={onToggle}
        aria-pressed={watched}
        aria-label={watched ? `Mark ${ep.title} as unwatched in this playlist` : `Mark ${ep.title} as watched in this playlist`}
        className={cn('grid size-8 shrink-0 place-items-center rounded-pill transition-colors', watched ? 'text-accent-text' : 'text-fg-3 hover:text-fg-1')}
      >
        <CheckCircle2 className="size-4" />
      </button>
    </li>
  );
}

/** "Resume · S2E2 · 41m left" / "Play next · Thor: Ragnarok". */
function nextLabel(next: NonNullable<PlaylistDetail['next']>): string {
  const it = next.item;
  const name = it.kind === 'episode' ? [it.showTitle, episodeCode(it.seasonNumber, it.episodeNumber, it.episodeEnd)].filter(Boolean).join(' ') : it.title;
  const left = next.started && next.durationS > 0 ? `${formatDuration(Math.max(60, next.durationS - next.positionS))} left` : null;
  return [name, left].filter(Boolean).join(' · ');
}

/** Edit mode: the background and logo (upload, pick from any TMDB title, or remove). */
function PlaylistArtControls({ playlist }: { playlist: PlaylistDetail }) {
  const uploadHero = useUploadCover(playlist.id);
  const uploadLogo = useUploadPlaylistLogo(playlist.id);
  const clear = useClearPlaylistArt(playlist.id);
  const heroFile = useRef<HTMLInputElement>(null);
  const logoFile = useRef<HTMLInputElement>(null);
  const [picking, setPicking] = useState<'hero' | 'logo' | null>(null);
  const onErr = (e: unknown) => toast({ title: 'Couldn’t update the artwork', description: errorMessage(e), variant: 'error' });
  const slotMenu = (slot: 'hero' | 'logo', label: string, has: boolean, busy: boolean) => (
    <DropdownMenu>
      <DropdownTrigger asChild>
        <Button size="sm" variant="secondary" icon={busy ? <Spinner className="size-4" /> : slot === 'hero' ? <ImageIcon className="size-4" /> : <Type className="size-4" />}>
          {label}
        </Button>
      </DropdownTrigger>
      <DropdownContent align="start">
        <DropdownItem icon={<Upload />} onSelect={() => (slot === 'hero' ? heroFile : logoFile).current?.click()}>
          Upload an image…
        </DropdownItem>
        <DropdownItem icon={<Search />} onSelect={() => setPicking(slot)}>
          Choose from a film or show…
        </DropdownItem>
        {has ? (
          <>
            <DropdownSeparator />
            <DropdownItem icon={<Trash2 />} onSelect={() => clear.mutate(slot, { onError: onErr })}>
              {slot === 'hero' ? 'Use the next title’s background' : 'Remove the logo'}
            </DropdownItem>
          </>
        ) : null}
      </DropdownContent>
    </DropdownMenu>
  );
  return (
    <div className="my-3 flex flex-wrap items-center gap-2">
      {slotMenu('hero', playlist.cover.custom ? 'Change background' : 'Add background', !!playlist.cover.custom, uploadHero.isPending)}
      {slotMenu('logo', playlist.logo ? 'Change logo' : 'Add logo', !!playlist.logo, uploadLogo.isPending)}
      <input
        ref={heroFile}
        type="file"
        accept="image/*"
        className="sr-only"
        aria-label="Upload background image"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) uploadHero.mutate(f, { onError: onErr });
          e.target.value = '';
        }}
      />
      <input
        ref={logoFile}
        type="file"
        accept="image/png,image/webp,image/svg+xml,image/*"
        className="sr-only"
        aria-label="Upload logo image"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) uploadLogo.mutate(f, { onError: onErr });
          e.target.value = '';
        }}
      />
      <TmdbArtPicker playlistId={playlist.id} slot={picking} onClose={() => setPicking(null)} />
    </div>
  );
}

/** Search any film or show on TMDB and pick one of its backdrops or logos. */
function TmdbArtPicker({ playlistId, slot, onClose }: { playlistId: number; slot: 'hero' | 'logo' | null; onClose: () => void }) {
  const [text, setText] = useState('');
  const q = useDebounced(text.trim(), 300);
  const results = useDiscover(q, !!slot);
  const [title, setTitle] = useState<{ kind: 'movie' | 'show'; tmdbId: number; name: string } | null>(null);
  const art = useTmdbArtwork(title?.kind ?? null, title?.tmdbId ?? null);
  const setArt = useSetPlaylistArt(playlistId);
  const list = slot === 'logo' ? (art.data?.logos ?? []) : (art.data?.backdrops ?? []);
  const close = () => {
    setTitle(null);
    onClose();
  };
  return (
    <Dialog open={!!slot} onOpenChange={(o) => !o && close()} title={slot === 'logo' ? 'Choose a logo' : 'Choose a background'}>
      {title ? (
        <div>
          <button type="button" onClick={() => setTitle(null)} className="mb-3 text-sm text-fg-2 hover:text-fg-0">
            ← {title.name}
          </button>
          {art.isPending ? (
            <div className="grid grid-cols-2 gap-2">
              {Array.from({ length: 4 }, (_, i) => (
                <Skeleton key={i} className="aspect-video" />
              ))}
            </div>
          ) : list.length === 0 ? (
            <p className="py-6 text-center text-sm text-fg-2">TMDB has no {slot === 'logo' ? 'logos' : 'backgrounds'} for this title.</p>
          ) : (
            <ul className="grid grid-cols-2 gap-2" data-testid="tmdb-art-grid">
              {list.map((a) => (
                <li key={a.path}>
                  <button
                    type="button"
                    disabled={setArt.isPending}
                    onClick={() =>
                      setArt.mutate(
                        { slot: slot!, tmdbPath: a.path },
                        {
                          onSuccess: () => {
                            toast({ title: slot === 'logo' ? 'Logo updated' : 'Background updated' });
                            close();
                          },
                          onError: (e) => toast({ title: 'Couldn’t use that image', description: errorMessage(e), variant: 'error' }),
                        },
                      )
                    }
                    className={cn('block w-full overflow-hidden rounded-md ring-accent hover:ring-2', slot === 'logo' ? 'bg-[repeating-conic-gradient(#2a2a2e_0_25%,#1c1c1f_0_50%)] bg-[length:16px_16px] p-3' : 'aspect-video bg-bg-3')}
                  >
                    <img src={a.url} alt="" loading="lazy" referrerPolicy="no-referrer" className={cn('w-full', slot === 'logo' ? 'h-16 object-contain' : 'h-full object-cover')} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div>
          <div className="relative mb-3">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-fg-2" aria-hidden />
            <input autoFocus className="field pl-9" type="search" placeholder="Search any film or show" aria-label="Search TMDB" value={text} onChange={(e) => setText(e.target.value)} />
          </div>
          <ul className="flex flex-col">
            {(results.data ?? []).map((r) => (
              <li key={`${r.kind}${r.tmdbId}`}>
                <button type="button" onClick={() => setTitle({ kind: r.kind, tmdbId: r.tmdbId, name: r.title })} className="flex w-full items-center gap-3 rounded-md py-1.5 text-left hover:bg-bg-3/60">
                  <div className="aspect-[2/3] w-10 shrink-0 overflow-hidden rounded-xs bg-bg-3">{r.posterUrl ? <img src={r.posterUrl} alt="" loading="lazy" referrerPolicy="no-referrer" className="size-full object-cover" /> : null}</div>
                  <span className="min-w-0 flex-1 truncate font-medium">{r.title}</span>
                  <span className="text-xs text-fg-2">{[r.kind === 'show' ? 'TV' : 'Film', r.year].filter(Boolean).join(' · ')}</span>
                </button>
              </li>
            ))}
            {q.length >= 2 && results.data && results.data.length === 0 ? <li className="py-6 text-center text-sm text-fg-2">No matches.</li> : null}
            {results.isError ? <li className="py-6 text-center text-sm text-fg-2">{errorMessage(results.error)}</li> : null}
          </ul>
        </div>
      )}
    </Dialog>
  );
}

function AddItemsDialog({ open, onOpenChange, playlistId }: { open: boolean; onOpenChange: (o: boolean) => void; playlistId: number }) {
  const [text, setText] = useState('');
  const q = useDebounced(text.trim(), 250);
  const results = useSearchQuery(q, 'all');
  const add = useAddToPlaylist();
  const [added, setAdded] = useState<Set<number>>(new Set());
  const [browsing, setBrowsing] = useState<number | null>(null);
  const items = results.data ? [...results.data.films, ...results.data.shows, ...results.data.episodes] : [];
  const addOne = (id: number) =>
    add.mutate(
      { playlistId, itemIds: [id] },
      {
        onSuccess: () => setAdded((prev) => new Set(prev).add(id)),
        onError: (err) => toast({ title: 'Couldn’t add', description: errorMessage(err), variant: 'error' }),
      },
    );
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Add to this playlist">
      <div className="relative mb-3">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-fg-2" aria-hidden />
        <input autoFocus className="field pl-9" type="search" placeholder="Search films, shows, episodes" aria-label="Search to add" value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      <ul className="flex flex-col">
        {q && results.isFetching && !results.data
          ? Array.from({ length: 4 }, (_, i) => (
              <li key={i} className="py-2">
                <Skeleton className="h-12" />
              </li>
            ))
          : items.map((it) => (
              <li key={it.id} className="flex flex-wrap items-center gap-3 py-1.5">
                <Artwork image={it.kind === 'episode' ? (it.still ?? it.poster) : it.poster} alt="" aspect={it.kind === 'episode' ? 'landscape' : 'poster'} sizes="80px" width={160} widths={[160, 240]} className={it.kind === 'episode' ? 'w-20 shrink-0' : 'w-10 shrink-0'} />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{it.title}</p>
                  <p className="truncate text-xs text-fg-2">{itemSubtitle(it)}</p>
                </div>
                {it.kind === 'show' ? (
                  <Button size="sm" variant="ghost" aria-expanded={browsing === it.id} onClick={() => setBrowsing(browsing === it.id ? null : it.id)}>
                    Episodes <ChevronRight className={cn('size-4 transition-transform', browsing === it.id && 'rotate-90')} />
                  </Button>
                ) : null}
                <IconButton
                  label={added.has(it.id) ? `${it.title} added` : `Add ${it.title}`}
                  variant={added.has(it.id) ? 'primary' : 'secondary'}
                  size="sm"
                  disabled={added.has(it.id)}
                  onClick={() => addOne(it.id)}
                >
                  {added.has(it.id) ? '✓' : <Plus className="size-4" />}
                </IconButton>
                {it.kind === 'show' && browsing === it.id ? <ShowEpisodePicker show={it} added={added} onAdd={addOne} /> : null}
              </li>
            ))}
        {q && results.data && items.length === 0 ? <li className="py-6 text-center text-sm text-fg-2">No matches.</li> : null}
      </ul>
    </Dialog>
  );
}

/** Pick single episodes of a show, season by season (e.g. a watch order across series). */
function ShowEpisodePicker({ show, added, onAdd }: { show: ItemSummary; added: Set<number>; onAdd: (id: number) => void }) {
  const seasons = useSeasons(show.id);
  const list = seasons.data ?? [];
  const [season, setSeason] = useState<number | null>(null);
  const current = season ?? list.find((x) => x.seasonNumber > 0)?.seasonNumber ?? list[0]?.seasonNumber ?? null;
  const eps = useEpisodes(show.id, current);
  return (
    <div className="w-full rounded-md border border-line-2 bg-bg-2/50 p-2" data-testid="episode-picker">
      <div className="no-scrollbar mb-2 flex gap-1.5 overflow-x-auto" role="tablist" aria-label={`${show.title} seasons`}>
        {list.map((x) => (
          <button
            key={x.id}
            type="button"
            role="tab"
            aria-selected={x.seasonNumber === current}
            onClick={() => setSeason(x.seasonNumber)}
            className={cn(chipClass(x.seasonNumber === current), 'h-8 px-3 text-xs')}
          >
            {seasonLabel(x.seasonNumber)}
          </button>
        ))}
      </div>
      <ul className="flex max-h-64 flex-col overflow-y-auto">
        {(eps.data ?? []).map((ep) => (
          <li key={ep.id} className="flex items-center gap-2 py-1 text-sm">
            <span className="tabular w-14 shrink-0 text-fg-2">{episodeCode(ep.seasonNumber, ep.episodeNumber)}</span>
            <span className="min-w-0 flex-1 truncate">{ep.title}</span>
            <IconButton
              label={added.has(ep.id) ? `${ep.title} added` : `Add ${ep.title}`}
              variant={added.has(ep.id) ? 'primary' : 'secondary'}
              size="sm"
              disabled={added.has(ep.id)}
              onClick={() => onAdd(ep.id)}
            >
              {added.has(ep.id) ? '✓' : <Plus className="size-4" />}
            </IconButton>
          </li>
        ))}
        {eps.isPending && current != null ? <li className="py-2 text-xs text-fg-2">Loading…</li> : null}
      </ul>
    </div>
  );
}

function PlaylistSkeleton() {
  return (
    <div className="page-x pt-[calc(var(--safe-top)+1.25rem)] lg:pt-8" aria-busy="true">
      <h1 className="sr-only">Loading playlist</h1>
      <div className="flex flex-col gap-5 sm:flex-row sm:items-end">
        <Skeleton className="mx-auto aspect-square w-48 sm:mx-0 sm:w-52" />
        <div className="flex-1">
          <Skeleton className="h-8 w-64" />
          <Skeleton className="mt-3 h-4 w-40" />
          <div className="mt-4 flex gap-2">
            <Skeleton className="h-11 w-24 !rounded-pill" />
            <Skeleton className="h-11 w-28 !rounded-pill" />
          </div>
        </div>
      </div>
      {Array.from({ length: 5 }, (_, i) => (
        <div key={i} className="mt-4 flex items-center gap-3">
          <Skeleton className="aspect-[2/3] w-12" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      ))}
    </div>
  );
}
