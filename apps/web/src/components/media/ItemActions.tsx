/**
 * Item quick actions, shared by card context menus (right-click / long-press) and desktop
 * hover overlays: play, watchlist, add to playlist, mark watched, go to show, remove from row.
 */
import { Bookmark, BookmarkCheck, Check, CircleCheck, ListPlus, Play, Trash2, Tv } from 'lucide-react';
import type { ItemSummary } from '@opex/shared';
import type { ReactNode } from 'react';
import { useToggleWatchlist } from '@/queries/lists';
import { itemServer, useSetWatched } from '@/queries/items';
import { ContextContent, ContextItem, ContextLabel, ContextMenu, ContextSeparator, ContextTrigger } from '@/components/ui/Menu';
import { toast } from '@/lib/toast';
import { openAddToPlaylist } from './addToPlaylist';
import { useScopedNavigate } from '@/components/ScopedLink';
import { isInProgress } from '@/lib/format';
import { usePlayBest } from '@/queries/sources';

/** Films and shows, yours or a friend's (your watchlist keeps friends' titles too). */
export function canWatchlist(item: ItemSummary) {
  return item.kind === 'movie' || item.kind === 'show';
}

/** Playlists hold this server's titles only. */
export function canPlaylist(item: ItemSummary) {
  return itemServer(item) === null;
}

export function useItemActions(item: ItemSummary) {
  const navigate = useScopedNavigate();
  const watchlist = useToggleWatchlist();
  const watched = useSetWatched();
  const playBest = usePlayBest();
  return {
    // A title on several servers (joined libraries) plays from the best copy.
    play: () => void playBest(item, item.sources),
    toggleWatchlist: () => {
      const add = !item.inWatchlist;
      watchlist.mutate(
        { itemId: item.id, add, server: itemServer(item) },
        {
          onError: () => toast({ title: 'Couldn’t update your watchlist', variant: 'error' }),
        },
      );
      toast({ title: add ? 'Added to Watchlist' : 'Removed from Watchlist', description: item.title });
    },
    addToPlaylist: () => openAddToPlaylist({ itemIds: [item.id], label: item.title, kind: item.kind }),
    toggleWatched: () => {
      const next = !item.state?.watched;
      watched.mutate(
        { itemId: item.id, watched: next, server: itemServer(item) },
        { onError: () => toast({ title: 'Couldn’t update watched state', variant: 'error' }) },
      );
    },
    /** Partly watched: back to the start without marking it watched first. */
    markUnwatched: () =>
      watched.mutate(
        { itemId: item.id, watched: false, server: itemServer(item) },
        { onError: () => toast({ title: 'Couldn’t update watched state', variant: 'error' }) },
      ),
    goToShow: item.showId
      ? () => void navigate({ to: '/show/$id', params: { id: String(item.showId) }, search: { season: item.seasonNumber ?? undefined } })
      : null,
  };
}

/** Wraps a card with a context menu (right-click on desktop, long-press on touch). */
export function ItemContextMenu({
  item,
  children,
  onRemoveFromRow,
  removeLabel = 'Remove from Continue Watching',
}: {
  item: ItemSummary;
  children: ReactNode;
  onRemoveFromRow?: () => void;
  removeLabel?: string;
}) {
  const a = useItemActions(item);
  const watched = !!item.state?.watched;
  return (
    <ContextMenu>
      <ContextTrigger asChild>{children}</ContextTrigger>
      <ContextContent>
        <ContextLabel>{item.kind === 'episode' && item.showTitle ? `${item.showTitle} · ${item.title}` : item.title}</ContextLabel>
        <ContextItem icon={<Play />} onSelect={a.play}>
          Play
        </ContextItem>
        {a.goToShow ? (
          <ContextItem icon={<Tv />} onSelect={a.goToShow}>
            Go to show
          </ContextItem>
        ) : null}
        {canWatchlist(item) ? (
          <ContextItem icon={item.inWatchlist ? <BookmarkCheck /> : <Bookmark />} onSelect={a.toggleWatchlist}>
            {item.inWatchlist ? 'Remove from Watchlist' : 'Add to Watchlist'}
          </ContextItem>
        ) : null}
        {canPlaylist(item) ? (
          <ContextItem icon={<ListPlus />} onSelect={a.addToPlaylist}>
            Add to playlist…
          </ContextItem>
        ) : null}
        <ContextItem icon={watched ? <CircleCheck /> : <Check />} onSelect={a.toggleWatched}>
          {watched ? 'Mark as unwatched' : 'Mark as watched'}
        </ContextItem>
        {isInProgress(item) ? (
          <ContextItem icon={<CircleCheck />} onSelect={a.markUnwatched}>
            Mark as unwatched
          </ContextItem>
        ) : null}
        {onRemoveFromRow ? (
          <>
            <ContextSeparator />
            <ContextItem icon={<Trash2 />} danger onSelect={onRemoveFromRow}>
              {removeLabel}
            </ContextItem>
          </>
        ) : null}
      </ContextContent>
    </ContextMenu>
  );
}

/**
 * Desktop hover/focus quick actions overlay (hidden on touch: tailwind hover variants need (hover:hover)).
 * Only the buttons take clicks; the gradient behind them lets clicks through to the card.
 */
export function QuickActions({ item }: { item: ItemSummary }) {
  const a = useItemActions(item);
  const watched = !!item.state?.watched;
  const btn =
    // The glass blur only while the buttons show: hidden, it still cost every poster a layer,
    // which made scrolling and zooming a large library stutter.
    'pointer-events-none grid size-9 place-items-center rounded-pill bg-[var(--glass)] group-hover:backdrop-blur-[20px] group-hover:backdrop-saturate-[1.6] group-focus-within:backdrop-blur-[20px] group-focus-within:backdrop-saturate-[1.6] border border-line-2 text-fg-0 hover:bg-accent hover:text-accent-fg transition-colors group-hover:pointer-events-auto group-focus-within:pointer-events-auto [&_svg]:size-4';
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-center gap-1.5 bg-gradient-to-t from-black/70 to-transparent p-2 pt-8 opacity-0 transition-opacity duration-[var(--dur-fast)] group-hover:opacity-100 group-focus-within:opacity-100 max-lg:hidden">
      <button type="button" className={btn} aria-label={`Play ${item.title}`} title="Play" onClick={stop(a.play)}>
        <Play className="fill-current" />
      </button>
      {canWatchlist(item) ? (
        <button
          type="button"
          className={btn}
          aria-label={item.inWatchlist ? 'Remove from Watchlist' : 'Add to Watchlist'}
          aria-pressed={item.inWatchlist}
          title={item.inWatchlist ? 'Remove from Watchlist' : 'Add to Watchlist'}
          onClick={stop(a.toggleWatchlist)}
        >
          {item.inWatchlist ? <BookmarkCheck className="fill-current" /> : <Bookmark />}
        </button>
      ) : null}
      {canPlaylist(item) ? (
        <button type="button" className={btn} aria-label="Add to playlist" title="Add to playlist" onClick={stop(a.addToPlaylist)}>
          <ListPlus />
        </button>
      ) : null}
      <button
        type="button"
        className={btn}
        aria-label={watched ? 'Mark as unwatched' : 'Mark as watched'}
        aria-pressed={watched}
        title={watched ? 'Mark as unwatched' : 'Mark as watched'}
        onClick={stop(a.toggleWatched)}
      >
        {watched ? <CircleCheck /> : <Check />}
      </button>
    </div>
  );
}

function stop(fn: () => void) {
  return (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    fn();
  };
}
