/** TV: season picker (compact number tabs, ?season=N) + episode list (HBO-style rows). */
import { Check, CircleCheck, ListPlus, MoreVertical, Play } from 'lucide-react';
import type { ItemDetail, ItemSummary } from '@opex/shared';
import { memo, useEffect, useRef } from 'react';
import { cn } from '@/lib/cn';
import { chipClass } from '@/components/ui/Controls';
import { episodeCode, formatDate, formatRuntime, isInProgress, plural, remainingSeconds, formatLeft, seasonLabel } from '@/lib/format';
import { useEpisodes, useSetWatched } from '@/queries/items';
import { Artwork } from '@/components/media/Artwork';
import { ProgressBar, WatchedTick } from '@/components/media/Bits';
import { QuickActions } from '@/components/media/ItemActions';
import { openAddToPlaylist } from '@/components/media/addToPlaylist';
import { Button, IconButton } from '@/components/ui/Button';
import { DropdownContent, DropdownItem, DropdownMenu, DropdownTrigger } from '@/components/ui/Menu';
import { ErrorState, Skeleton } from '@/components/ui/States';
import { ScopedLink, useScopedNavigate } from '@/components/ScopedLink';
import { currentScope } from '@/lib/serverScope';
import { OfflineIconButton, SeasonDownloadButton } from '@/components/offline/OfflineControls';

export function EpisodeSection({ show, season, pathname }: { show: ItemDetail; season: number | null; pathname: string }) {
  const navigate = useScopedNavigate();
  const seasons = [...show.seasons].sort((a, b) => (a.seasonNumber === 0 ? 1 : b.seasonNumber === 0 ? -1 : a.seasonNumber - b.seasonNumber));
  const defaultSeason = show.playTarget?.seasonNumber ?? seasons.find((s) => s.seasonNumber > 0)?.seasonNumber ?? seasons[0]?.seasonNumber ?? null;
  const current = season != null && seasons.some((s) => s.seasonNumber === season) ? season : defaultSeason;
  const eps = useEpisodes(show.id, current);
  const currentSeason = seasons.find((s) => s.seasonNumber === current);
  const setWatched = useSetWatched();
  const tabsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    tabsRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [current]);

  if (seasons.length === 0) return null;
  const select = (n: number) =>
    void navigate({ to: '/show/$id', params: { id: String(show.id) }, search: { season: n }, replace: true, resetScroll: false });

  return (
    <section className="relative mt-10" aria-labelledby="episodes-heading">
      <div className="page-x mb-4 flex flex-wrap items-center gap-x-4 gap-y-3">
        <h2 id="episodes-heading" className="text-xl font-semibold">
          {current != null ? seasonLabel(current) : 'Episodes'}
        </h2>
        {currentSeason ? (
          <span className="text-sm text-fg-2">
            {plural(currentSeason.episodeCount, 'episode')}
            {currentSeason.airYear ? ` · ${currentSeason.airYear}` : ''}
          </span>
        ) : null}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {currentSeason && currentSeason.unwatchedCount > 0 ? (
            <Button size="sm" variant="ghost" onClick={() => setWatched.mutate({ itemId: currentSeason.id, watched: true })} icon={<Check className="size-4" />}>
              Mark season watched
            </Button>
          ) : currentSeason ? (
            <Button size="sm" variant="ghost" onClick={() => setWatched.mutate({ itemId: currentSeason.id, watched: false })} icon={<CircleCheck className="size-4" />}>
              Mark season unwatched
            </Button>
          ) : null}
          {currentSeason && current != null ? (
            <SeasonDownloadButton episodes={eps.data ?? []} label={`${show.title} ${seasonLabel(current)}`} />
          ) : null}
        </div>
      </div>
      {seasons.length > 1 ? (
        <div
          ref={tabsRef}
          data-testid="season-picker"
          role="tablist"
          aria-label="Seasons"
          className="no-scrollbar page-x mb-5 flex gap-2 overflow-x-auto"
          data-pathname={pathname}
        >
          {seasons.map((s) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              data-testid={`season-option-${s.seasonNumber}`}
              aria-selected={s.seasonNumber === current}
              aria-label={seasonLabel(s.seasonNumber)}
              onClick={() => select(s.seasonNumber)}
              className={cn(
                chipClass(s.seasonNumber === current),
                'h-10 min-w-12 justify-center px-3.5 font-semibold',
              )}
            >
              {s.seasonNumber === 0 ? 'Specials' : `S${s.seasonNumber}`}
              {s.unwatchedCount === 0 && s.episodeCount > 0 ? <span className="sr-only"> (watched)</span> : null}
            </button>
          ))}
        </div>
      ) : null}
      <div className="page-x">
        {eps.isPending ? (
          <ul className="flex flex-col gap-4">
            {Array.from({ length: 4 }, (_, i) => (
              <li key={i} className="flex gap-4">
                <Skeleton className="aspect-video w-36 shrink-0 sm:w-56" />
                <div className="flex-1">
                  <Skeleton className="h-4 w-1/2" />
                  <Skeleton className="mt-2 h-3 w-1/4" />
                  <Skeleton className="mt-3 h-3 w-full" />
                </div>
              </li>
            ))}
          </ul>
        ) : eps.isError ? (
          <ErrorState error={eps.error} onRetry={() => void eps.refetch()} compact />
        ) : (
          <ul className="flex flex-col divide-y divide-line-1">
            {(eps.data ?? []).map((ep) => (
              <EpisodeRow key={ep.id} ep={ep} />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

const EpisodeRow = memo(function EpisodeRow({ ep }: { ep: ItemSummary }) {
  const navigate = useScopedNavigate();
  const setWatched = useSetWatched();
  const watched = !!ep.state?.watched;
  const inProgress = isInProgress(ep);
  const rem = remainingSeconds(ep);
  const play = () => void navigate({ to: '/watch/$itemId', params: { itemId: String(ep.id) } });
  const num = ep.episodeNumber != null ? (ep.episodeEnd && ep.episodeEnd > ep.episodeNumber ? `${ep.episodeNumber}–${ep.episodeEnd}` : ep.episodeNumber) : null;
  return (
    <li data-testid="episode-row" data-episode-number={ep.episodeNumber ?? undefined} className="group relative flex gap-3 py-4 sm:gap-5">
      <div className="relative w-36 shrink-0 overflow-hidden rounded-md sm:w-56 lg:w-64">
        <button type="button" onClick={play} className="relative block w-full rounded-md" aria-label={`Play episode ${num ?? ''}: ${ep.title}`}>
          <Artwork image={ep.still ?? ep.backdrop} alt="" aspect="landscape" sizes="(min-width: 1024px) 256px, (min-width: 640px) 224px, 144px" widths={[240, 320, 480, 640]} />
          <span className="absolute inset-0 grid place-items-center rounded-md bg-black/0 transition-colors group-hover:bg-black/30">
            {/* Desktop shows the full quick-action bar instead (below). */}
            <span className="glass grid size-10 place-items-center rounded-pill border border-white/20 text-white opacity-90 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 lg:hidden">
              <Play className="size-4 translate-x-px fill-current" />
            </span>
          </span>
          {inProgress ? <ProgressBar value={ep.state!.progress} className="absolute inset-x-2 bottom-2" /> : null}
          {watched ? <WatchedTick className="absolute top-1.5 right-1.5 size-5" /> : null}
        </button>
        <QuickActions item={ep} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-semibold">
              {num != null ? <span className="tabular text-fg-2">{episodeCode(ep.seasonNumber, ep.episodeNumber, ep.episodeEnd)} · </span> : null}
              <ScopedLink to="/episode/$id" params={{ id: String(ep.id) }} className="hover:underline">
                {ep.title}
              </ScopedLink>
            </h3>
            <p className="mt-0.5 text-xs text-fg-2">
              {[inProgress && rem != null ? formatLeft(rem) : formatRuntime(ep.runtimeMin), formatDate(ep.airDate)].filter(Boolean).join(' · ')}
            </p>
          </div>
          <OfflineIconButton item={ep} className="-mt-1" />
          <DropdownMenu>
            <DropdownTrigger asChild>
              <IconButton label={`More for ${ep.title}`} size="sm" className="-mt-1 -mr-2">
                <MoreVertical className="size-4" />
              </IconButton>
            </DropdownTrigger>
            <DropdownContent>
              <DropdownItem icon={<Play />} onSelect={play}>
                {inProgress ? 'Resume' : 'Play'}
              </DropdownItem>
              <DropdownItem icon={watched ? <CircleCheck /> : <Check />} onSelect={() => setWatched.mutate({ itemId: ep.id, watched: !watched })}>
                {watched ? 'Mark as unwatched' : 'Mark as watched'}
              </DropdownItem>
              {inProgress ? (
                // Partly watched: start again without marking it watched first.
                <DropdownItem icon={<CircleCheck />} onSelect={() => setWatched.mutate({ itemId: ep.id, watched: false })}>
                  Mark as unwatched
                </DropdownItem>
              ) : null}
              {currentScope() === null ? (
                <DropdownItem icon={<ListPlus />} onSelect={() => openAddToPlaylist({ itemIds: [ep.id], label: `${ep.showTitle ?? ''} · ${ep.title}`, kind: 'episode' })}>
                  Add to playlist…
                </DropdownItem>
              ) : null}
            </DropdownContent>
          </DropdownMenu>
        </div>
        {ep.overview ? <p className="mt-1.5 line-clamp-2 text-sm text-fg-1 sm:line-clamp-3">{ep.overview}</p> : null}
      </div>
    </li>
  );
});
