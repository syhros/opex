import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Clapperboard } from 'lucide-react';
import { homeLayout, type HomeRow, type ItemSummary } from '@opex/shared';
import { useCallback, type ReactNode } from 'react';
import { episodeCode, plural } from '@/lib/format';
import { useDocumentTitle } from '@/lib/hooks';
import { useHome, useRemoveFromContinue, undoRemoveFromContinue } from '@/queries/items';
import { useMe, usePrefs } from '@/queries/auth';
import { currentScope } from '@/lib/serverScope';
import { DiscoverRow } from '@/components/media/DiscoverRow';
import { LandscapeCard, LandscapeSkeleton, PosterCard, PosterSkeleton } from '@/components/media/Cards';
import { PlaylistWideCard } from '@/components/media/Playlist';
import { Row, RowItem } from '@/components/media/Row';
import { PullToRefresh } from '@/components/PullToRefresh';
import { HomeUpdateCard } from '@/components/Updates';
import { EmptyState, ErrorState } from '@/components/ui/States';
import { toast } from '@/lib/toast';
import { Hero, HeroSkeleton } from './Hero';
import { titleKey } from '@/components/media/ItemScope';

export function HomePage() {
  useDocumentTitle('Home');
  const home = useHome();
  const me = useMe();
  const layout = homeLayout(usePrefs().homeRows);
  // TMDB's lists are this server's; a friend's Home shows only their libraries.
  const local = currentScope() === null;
  const refresh = useCallback(() => home.refetch(), [home]);

  return (
    <PullToRefresh onRefresh={refresh}>
      <h1 className="sr-only">Home</h1>
      {home.isPending ? (
        <HomeSkeleton />
      ) : home.isError ? (
        <div className="page-x pt-[calc(var(--safe-top)+1rem)] lg:pt-8">
          <ErrorState error={home.error} onRetry={() => void home.refetch()} />
        </div>
      ) : (
        <>
          {home.data.hero.length > 0 ? <Hero items={home.data.hero} /> : <div className="h-[calc(var(--safe-top)+1.5rem)] lg:h-8" />}
          <HomeUpdateCard />
          {/* Playlists don't count: they hold library titles, so without a library they're empty too. */}
          {home.data.rows.every((r) => r.items.length === 0) ? (
            <EmptyState
              icon={<Clapperboard />}
              title="Your library is empty"
              action={
                me.data?.isAdmin ? (
                  <Link to="/settings" search={{ section: 'libraries' }} className="font-semibold text-accent-text">
                    Manage libraries
                  </Link>
                ) : null
              }
            >
              {me.data?.isAdmin
                ? 'Once a scan finishes, films and shows appear here.'
                : 'Films and shows appear here once the person who runs this opex adds them, or gives you a library.'}
            </EmptyState>
          ) : layout.every((r) => !r.on) ? (
            <EmptyState
              icon={<Clapperboard />}
              title="Every Home row is switched off"
              action={
                <Link to="/settings" search={{ section: 'home' }} className="font-semibold text-accent-text">
                  Choose Home rows
                </Link>
              }
            >
              Your films and shows are still in your libraries.
            </EmptyState>
          ) : null}
          <div className="flex flex-col gap-8 lg:gap-10">
            {layout
              .filter((r) => r.on)
              .flatMap(({ id }): ReactNode[] => {
                if (id === 'trending-movies' || id === 'trending-shows') {
                  return local ? [<DiscoverRow key={id} list="trending" kind={id === 'trending-movies' ? 'movie' : 'show'} />] : [];
                }
                // "Because you watched" can be several rows; they keep their slot together.
                return home.data.rows.filter((row) => row.kind === id).map((row) => <HomeRowView key={row.id} row={row} />);
              })}
          </div>
        </>
      )}
    </PullToRefresh>
  );
}

export function HomeRowView({ row }: { row: HomeRow }) {
  if (row.kind === 'playlists') {
    if (!row.playlists?.length) return null;
    return (
      <Row title={row.title} testId={`home-row-${row.kind}`} layout="landscape" inset="gutter">
        {row.playlists.map((p) => (
          <RowItem key={p.id} layout="landscape">
            <PlaylistWideCard playlist={p} />
          </RowItem>
        ))}
      </Row>
    );
  }
  if (row.items.length === 0) return null;
  if (row.kind === 'continue') return <ContinueRow row={row} />;
  if (row.kind === 'recent-episodes') return <RecentEpisodesRow row={row} />;
  const layout = row.layout;
  return (
    <Row
      inset="gutter"
      title={row.title}
      testId={`home-row-${row.kind}`}
      layout={layout}
      action={
        row.kind === 'watchlist' ? (
          <Link to="/lists" search={{ tab: 'watchlist' }} className="text-sm font-medium text-fg-2 hover:text-fg-0">
            See all
          </Link>
        ) : null
      }
    >
      {row.items.map((item) => (
        <RowItem key={titleKey(item)} layout={layout}>
          {layout === 'landscape' ? <LandscapeCard item={item} /> : <PosterCard item={item} noRating={row.kind === 'recent-movies'} showNew />}
        </RowItem>
      ))}
    </Row>
  );
}

function ContinueRow({ row }: { row: HomeRow }) {
  const remove = useRemoveFromContinue();
  const qc = useQueryClient();
  const onRemove = (item: ItemSummary) => {
    remove.mutate(item, {
      onError: () => toast({ title: 'Couldn’t remove that item', variant: 'error' }),
    });
    toast({
      title: 'Removed from Continue Watching',
      description: item.kind === 'episode' ? `${item.showTitle ?? ''} · ${episodeCode(item.seasonNumber, item.episodeNumber)}` : item.title,
      action: { label: 'Undo', onClick: () => void undoRemoveFromContinue(qc, item) },
    });
  };
  return (
    <Row
      inset="gutter"
      title={row.title}
      testId="home-row-continue"
      layout="landscape"
      action={
        <Link to="/continue" className="text-sm font-medium text-fg-2 hover:text-fg-0">
          See all
        </Link>
      }
    >
      {row.items.map((item, i) => (
        <RowItem key={titleKey(item)} layout="landscape">
          <LandscapeCard item={item} play splash onRemove={() => onRemove(item)} priority={i < 2} />
        </RowItem>
      ))}
    </Row>
  );
}

/** Recently added episodes, one card per show (the server may pre-group via newEpisodeCount). */
export function groupEpisodesByShow(items: ItemSummary[]): { item: ItemSummary; count: number }[] {
  const groups = new Map<string, { item: ItemSummary; count: number }>();
  for (const it of items) {
    // A friend's show (joined Home) is apart from a show of the same id here.
    const key = `${it.remote?.serverId ?? ''}:${it.showId ?? `i${it.id}`}`;
    const g = groups.get(key);
    const n = it.newEpisodeCount ?? 1;
    if (g) g.count += n;
    else groups.set(key, { item: it, count: n });
  }
  return [...groups.values()];
}

function RecentEpisodesRow({ row }: { row: HomeRow }) {
  const groups = groupEpisodesByShow(row.items);
  return (
    <Row title={row.title} testId="home-row-recent-episodes" layout="landscape" inset="gutter">
      {groups.map(({ item, count }) => (
        <RowItem key={titleKey(item, item.showId ?? item.id)} layout="landscape">
          <LandscapeCard
            item={item.showId ? { ...item, kind: 'season', id: item.id } : item}
            title={item.showTitle ?? item.title}
            subtitle={count > 1 ? plural(count, 'new episode') : [episodeCode(item.seasonNumber, item.episodeNumber), item.title].filter(Boolean).join(' · ')}
            badge={item.isNew ? 'New' : undefined}
            splash
          />
        </RowItem>
      ))}
    </Row>
  );
}

function HomeSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading">
      <HeroSkeleton />
      <div className="flex flex-col gap-8">
        <div>
          <div className="page-x mb-3">
            <div className="skeleton h-5 w-44" />
          </div>
          <div className="page-x flex gap-3 overflow-hidden">
            {Array.from({ length: 4 }, (_, i) => (
              <LandscapeSkeleton key={i} className="w-[76vw] max-w-[22rem] shrink-0 sm:w-[17.5rem] lg:w-[18.75rem]" />
            ))}
          </div>
        </div>
        <div>
          <div className="page-x mb-3">
            <div className="skeleton h-5 w-52" />
          </div>
          <div className="page-x flex gap-3 overflow-hidden">
            {Array.from({ length: 8 }, (_, i) => (
              <PosterSkeleton key={i} className="w-[31vw] max-w-[11rem] shrink-0 sm:w-[9.5rem] lg:w-[11rem]" />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
