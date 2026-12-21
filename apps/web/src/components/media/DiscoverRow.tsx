/**
 * A TMDB list (trending this week, popular, top rated) as a poster row. Titles you have open
 * their page here and say "In library"; the rest open their info page, with a quick Watchlist
 * button on the poster. With joined libraries, a title only a friend has says whose server it's on.
 */
import { Link } from '@tanstack/react-router';
import { Check, Plus, Users } from 'lucide-react';
import type { DiscoverList, DiscoverResult } from '@opex/shared';
import { cn } from '@/lib/cn';
import { toast } from '@/lib/toast';
import { useDiscoverList, useToggleWanted } from '@/queries/discover';
import { Row, RowItem } from './Row';
import { PosterSkeleton } from './Cards';

export const DISCOVER_LIST_TITLES: Record<DiscoverList, Record<'movie' | 'show', string>> = {
  trending: { movie: 'Trending Films', show: 'Trending Series' },
  popular: { movie: 'Popular Films', show: 'Popular Series' },
  top_rated: { movie: 'Top Rated Films', show: 'Top Rated Series' },
};

export function DiscoverRow({ list, kind, inset = 'gutter' }: { list: DiscoverList; kind: 'movie' | 'show'; inset?: 'content' | 'gutter' }) {
  const q = useDiscoverList(list, kind);
  const title = DISCOVER_LIST_TITLES[list][kind];
  const testId = `discover-row-${list}-${kind}`;
  // No TMDB key, TMDB down with nothing kept, or nothing for this account: leave the row out.
  if (q.isError || (q.data && q.data.length === 0)) return null;
  return (
    <Row title={title} testId={testId} layout="poster" inset={inset}>
      {q.data
        ? q.data.map((d) => (
            <RowItem key={`${d.kind}-${d.tmdbId}`} layout="poster">
              <DiscoverCard d={d} />
            </RowItem>
          ))
        : Array.from({ length: 6 }, (_, i) => (
            <RowItem key={i} layout="poster">
              <PosterSkeleton />
            </RowItem>
          ))}
    </Row>
  );
}

function DiscoverCard({ d }: { d: DiscoverResult }) {
  const toggle = useToggleWanted();
  const label = [d.title, d.year].filter(Boolean).join(', ');
  const onFriend = d.inLibraryItemId === null && d.friends?.length ? (d.friends.length === 1 ? `On ${d.friends[0]}` : 'On friends’ servers') : null;
  const poster = (
    <div className="relative aspect-[2/3] overflow-hidden rounded-md bg-bg-3 shadow-card ring-line-2 group-hover:ring-1">
      {d.posterUrl ? (
        <img src={d.posterUrl} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" className="size-full object-cover" />
      ) : (
        <span className="grid size-full place-items-center p-2 text-center text-sm font-semibold text-fg-2">{d.title}</span>
      )}
      {d.inLibraryItemId !== null ? (
        <span className="glass absolute top-2 left-2 inline-flex items-center gap-1 rounded-xs border border-line-2 px-1.5 py-0.5 text-2xs font-semibold tracking-wide uppercase">
          <Check className="size-3" aria-hidden /> In library
        </span>
      ) : onFriend ? (
        <span
          data-testid="discover-card-friend"
          className="glass absolute top-2 left-2 inline-flex max-w-[calc(100%-1rem)] items-center gap-1 rounded-xs border border-line-2 px-1.5 py-0.5 text-2xs font-semibold tracking-wide uppercase"
        >
          <Users className="size-3 shrink-0" aria-hidden /> <span className="truncate">{onFriend}</span>
        </span>
      ) : null}
    </div>
  );
  return (
    <div className="group no-callout relative min-w-0" data-testid="discover-card" data-tmdb-id={d.tmdbId}>
      <div className="relative transition-transform duration-[var(--dur-base)] ease-out lg:group-hover:scale-[1.02]">
        {d.inLibraryItemId !== null ? (
          <Link
            to={d.kind === 'movie' ? '/movie/$id' : '/show/$id'}
            params={{ id: String(d.inLibraryItemId) }}
            aria-label={`${label}, in your library`}
            className="block rounded-md"
          >
            {poster}
          </Link>
        ) : (
          <Link to="/title/$kind/$tmdbId" params={{ kind: d.kind, tmdbId: String(d.tmdbId) }} aria-label={onFriend ? `${label}, ${onFriend.replace('On', 'on')}` : `${label}, not in your library`} className="block rounded-md">
            {poster}
          </Link>
        )}
        {d.inLibraryItemId === null ? (
          <button
            type="button"
            aria-pressed={d.wanted}
            aria-label={d.wanted ? `Remove ${d.title} from your Watchlist` : `Add ${d.title} to your Watchlist`}
            data-testid="discover-card-watchlist"
            onClick={() =>
              toggle.mutate(
                { add: !d.wanted, input: { kind: d.kind, tmdbId: d.tmdbId, title: d.title, year: d.year, overview: d.overview, posterPath: d.posterPath } },
                { onSuccess: () => toast({ title: d.wanted ? `Removed ${d.title} from your Watchlist` : `Added ${d.title} to your Watchlist` }) },
              )
            }
            className={cn(
              'glass absolute right-2 bottom-2 grid size-8 place-items-center rounded-pill border border-line-2 transition-opacity duration-[var(--dur-fast)]',
              d.wanted ? 'bg-accent text-accent-fg' : 'text-fg-0 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within:opacity-100 [@media(hover:hover)]:group-hover:opacity-100',
            )}
          >
            {d.wanted ? <Check className="size-4" /> : <Plus className="size-4" />}
          </button>
        ) : null}
      </div>
      <div className="mt-2 min-w-0 px-0.5">
        <p className="truncate text-sm font-medium text-fg-0">{d.title}</p>
        <p className="truncate text-xs text-fg-2">{[d.year, d.rating ? `★ ${d.rating}` : null].filter(Boolean).join(' · ')}</p>
      </div>
    </div>
  );
}
