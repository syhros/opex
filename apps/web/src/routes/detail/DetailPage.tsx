import { useParams, useRouterState, useSearch } from '@tanstack/react-router';
import { BackButton } from '@/components/shell/BackButton';
import { Bookmark, BookmarkCheck, Captions, Check, CircleCheck, Download, Info, ListPlus, MoreHorizontal, Play, RefreshCw, Wrench } from 'lucide-react';
import type { ItemDetail, PersonCredit } from '@opex/shared';
import { imageSrcSet, imageUrl } from '@/lib/images';
import { onePerPerson } from '@/lib/people';
import { forwardRef, useState } from 'react';
import { blurhashToDataUrl } from '@/lib/blurhash';
import { cn } from '@/lib/cn';
import { Button } from '@/components/ui/Button';
import { formatRuntime, playButtonLabel, plural } from '@/lib/format';
import { useDocumentTitle } from '@/lib/hooks';
import { useItem, useRefreshItem, useSetWatched } from '@/queries/items';
import { useToggleWatchlist } from '@/queries/lists';
import { Artwork } from '@/components/media/Artwork';
import { TechBadgeList } from '@/components/media/Bits';
import { openAddToPlaylist } from '@/components/media/addToPlaylist';
import { Row, RowItem } from '@/components/media/Row';
import { DropdownContent, DropdownItem, DropdownMenu, DropdownSeparator, DropdownTrigger } from '@/components/ui/Menu';
import { ErrorState, Skeleton } from '@/components/ui/States';
import { toast } from '@/lib/toast';
import { useMe } from '@/queries/auth';
import { EpisodeSection } from './EpisodeList';
import { MediaInfoSheet } from './MediaInfoSheet';
import { DetailExtras } from './DetailExtras';
import { FixMatchDialog } from './FixMatchDialog';
import { DownloadStatus, playGate } from '@/components/downloads/DownloadStatus';
import { ReleaseSearchDialog } from '@/components/downloads/ReleaseSearchDialog';
import { useDownloadFor, useDownloadsReady } from '@/queries/downloads';
import { SubtitlesPanel } from '@/components/subtitles/SubtitlesPanel';
import { SeriesSubtitles } from './SeriesSubtitles';
import { ScopedLink, useScopedNavigate } from '@/components/ScopedLink';
import { useServerScope } from '@/components/ScopedLink';

export function DetailPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const itemId = Number(id);
  const q = useItem(itemId);
  useDocumentTitle(q.data?.title);
  if (q.isPending) return <DetailSkeleton />;
  if (q.isError)
    return (
      <div className="page-x pt-[calc(var(--safe-top)+2rem)] lg:pt-12">
        <h1 className="sr-only">Details</h1>
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </div>
    );
  return <Detail item={q.data} />;
}

function Detail({ item }: { item: ItemDetail }) {
  const navigate = useScopedNavigate();
  const me = useMe();
  // On a friend's server only browsing and watching apply: no admin tools, lists or downloads.
  const remote = useServerScope() !== null;
  const localAdmin = !!me.data?.isAdmin && !remote;
  const search = useSearch({ strict: false }) as { season?: number };
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const watchlist = useToggleWatchlist();
  const watched = useSetWatched();
  const refresh = useRefreshItem();
  const [infoOpen, setInfoOpen] = useState(false);
  const [fixOpen, setFixOpen] = useState(false);
  const [releasesOpen, setReleasesOpen] = useState(false);
  const [subsOpen, setSubsOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const isShow = item.kind === 'show';
  const target = item.playTarget ?? (isShow ? null : item);
  const canDownload = (item.kind === 'movie' || isShow) && !!item.tmdbId && !remote;
  const downloads = useDownloadFor(isShow ? 'show' : 'movie', canDownload ? item.tmdbId : null);
  const canSearch = useDownloadsReady(localAdmin) && canDownload;
  const gate = playGate(downloads, target?.id);
  const { verb, detail } = playButtonLabel(target);
  const isWatched = !!item.state?.watched || (isShow && item.unwatchedCount === 0 && (item.episodeCount ?? 0) > 0);
  const backdrop = item.backdrop ?? item.still;
  const placeholder = backdrop ? blurhashToDataUrl(backdrop.blurhash) : null;
  const directors = item.crew.filter((c) => c.job === 'Director' || c.job === 'Creator');
  const writers = item.crew.filter((c) => c.job && /writer|screenplay/i.test(c.job)).slice(0, 3);

  const meta = [
    item.year,
    isShow ? (item.seasons.length ? plural(item.seasons.filter((s) => s.seasonNumber > 0).length || item.seasons.length, 'season') : 'TV') : formatRuntime(item.runtimeMin),
    item.certification,
    item.genres.slice(0, 3).join(', '),
  ].filter(Boolean);

  const play = () => {
    if (target) void navigate({ to: '/watch/$itemId', params: { itemId: String(target.id) } });
  };

  return (
    <article className="relative lg:-mt-[var(--topnav-h)]">
      <BackButton />
      {/* Full-bleed backdrop */}
      <div className="absolute inset-x-0 top-0 -z-0 h-[72vh] max-h-[52rem] min-h-[26rem] overflow-hidden lg:h-[100svh] lg:max-h-none" aria-hidden>
        <div
          className="hero-art absolute inset-0"
          style={placeholder ? { backgroundImage: `url(${placeholder})`, backgroundSize: 'cover', backgroundPosition: 'center' } : undefined}
        >
          {backdrop ? (
            <img
              src={imageUrl(backdrop.id, 1280)}
              srcSet={imageSrcSet(backdrop.id, [640, 960, 1280, 1920])}
              sizes="100vw"
              alt=""
              width={1920}
              height={1080}
              fetchPriority="high"
              className="size-full object-cover object-top"
            />
          ) : null}
        </div>
        <div className="hero-scrim absolute inset-0" />
        <div className="hero-fade absolute inset-x-0 bottom-0 h-[60%]" />
      </div>

      {/* Large screens: the title, synopsis and credits fill the first screen and sit at
          its bottom; cast and the rest start below the fold. */}
      <div className="page-x relative pt-[42vh] lg:flex lg:min-h-[100svh] lg:flex-col lg:justify-end lg:pt-[calc(var(--topnav-h)+6rem)] lg:pb-12">
        <div className="max-w-3xl">
          {item.logo ? (
            <h1 data-testid="detail-title" className="mb-4">
              <img
                src={imageUrl(item.logo.id, 640)}
                alt={item.title}
                width={item.logo.width ?? 640}
                height={item.logo.height ?? 240}
                className="h-auto max-h-28 w-auto max-w-[80%] object-contain object-left drop-shadow-[0_2px_16px_rgba(0,0,0,0.6)] lg:max-h-40"
              />
            </h1>
          ) : (
            <h1 data-testid="detail-title" className="mb-3 text-3xl font-bold tracking-tight drop-shadow sm:text-4xl">
              {item.title}
            </h1>
          )}
          <p className="text-base text-fg-1">{meta.join(' · ')}</p>
          <TechBadgeList badges={item.badges} className="mt-3" />

          <div className="mt-5 flex flex-wrap items-center gap-2.5">
            <Button
              variant="primary"
              size="lg"
              data-testid="play-button"
              onClick={play}
              disabled={!target || gate.blocked}
              title={gate.note ?? undefined}
              className="w-full min-w-[10rem] sm:w-auto"
            >
              <Play className="size-5 fill-current" />
              <span>{verb}</span>
              {detail ? <span className="font-normal opacity-80">· {detail}</span> : null}
            </Button>
            {(item.kind === 'movie' || isShow) && !remote ? (
              <ActionButton
                testId="watchlist-toggle"
                label="Watchlist"
                fullLabel={item.inWatchlist ? 'Remove from Watchlist' : 'Add to Watchlist'}
                pressed={item.inWatchlist}
                icon={item.inWatchlist ? <BookmarkCheck className="size-5 fill-current" /> : <Bookmark className="size-5" />}
                onClick={() => {
                  watchlist.mutate({ itemId: item.id, add: !item.inWatchlist });
                  toast({ title: item.inWatchlist ? 'Removed from Watchlist' : 'Added to Watchlist', description: item.title });
                }}
              />
            ) : null}
            <ActionButton
              testId="watched-toggle"
              label="Watched"
              fullLabel={isWatched ? 'Mark as unwatched' : 'Mark as watched'}
              pressed={isWatched}
              icon={isWatched ? <CircleCheck className="size-5 text-accent-text" /> : <Check className="size-5" />}
              onClick={() => watched.mutate({ itemId: item.id, watched: !isWatched })}
            />
            {!remote ? (
              <ActionButton
                testId="add-to-playlist"
                label="Playlist"
                fullLabel="Add to playlist"
                icon={<ListPlus className="size-5" />}
                onClick={() => openAddToPlaylist({ itemIds: [item.id], label: item.title, kind: item.kind })}
              />
            ) : null}
            <DropdownMenu>
              <DropdownTrigger asChild>
                <ActionButton label="More" fullLabel="More actions" icon={<MoreHorizontal className="size-5" />} />
              </DropdownTrigger>
              <DropdownContent align="start">
                <DropdownItem icon={<Info />} onSelect={() => setInfoOpen(true)}>
                  Media info
                </DropdownItem>
                {localAdmin ? (
                  <>
                    <DropdownSeparator />
                    <DropdownItem icon={<Wrench />} onSelect={() => setFixOpen(true)}>
                      Fix match
                    </DropdownItem>
                    <DropdownItem
                      icon={<RefreshCw />}
                      onSelect={() =>
                        refresh.mutate(item.id, {
                          onSuccess: () => toast({ title: 'Refreshing metadata', description: item.title }),
                          onError: () => toast({ title: 'Couldn’t refresh metadata', variant: 'error' }),
                        })
                      }
                    >
                      Refresh metadata
                    </DropdownItem>
                    <DropdownItem icon={<Captions />} onSelect={() => setSubsOpen(true)}>
                      Find subtitles
                    </DropdownItem>
                    {canSearch ? (
                      <DropdownItem icon={<Download />} onSelect={() => setReleasesOpen(true)}>
                        Search for releases
                      </DropdownItem>
                    ) : null}
                  </>
                ) : null}
              </DropdownContent>
            </DropdownMenu>
          </div>

          {gate.note && !downloads.length ? <p className="mt-2 text-sm text-fg-1">{gate.note}</p> : null}
          {/* Finished downloads are already in the library: only show ones still arriving. */}
          <DownloadStatus downloads={downloads.filter((d) => d.state !== 'completed')} isAdmin={localAdmin} />

          {item.tagline ? <p className="mt-6 text-md font-medium text-fg-1 italic">{item.tagline}</p> : null}
          {item.overview ? (
            <div className="mt-3">
              <p className={cn('max-w-2xl text-base text-fg-1', !expanded && 'line-clamp-3')}>{item.overview}</p>
              {item.overview.length > 220 ? (
                <button type="button" onClick={() => setExpanded((e) => !e)} className="mt-1 text-sm font-semibold text-fg-0 hover:text-accent-text">
                  {expanded ? 'Less' : 'More'}
                </button>
              ) : null}
            </div>
          ) : null}
          {directors.length || writers.length ? (
            <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              {directors.length ? (
                <>
                  <dt className="text-fg-2">{isShow ? 'Created by' : 'Director'}</dt>
                  <dd>
                    <CrewLinks people={directors} />
                  </dd>
                </>
              ) : null}
              {writers.length ? (
                <>
                  <dt className="text-fg-2">Writers</dt>
                  <dd>
                    <CrewLinks people={writers} />
                  </dd>
                </>
              ) : null}
              {item.studios.length ? (
                <>
                  <dt className="text-fg-2">Studio</dt>
                  <dd className="text-fg-1">{item.studios.slice(0, 2).join(', ')}</dd>
                </>
              ) : null}
            </dl>
          ) : null}
        </div>
      </div>

      {isShow && !remote ? <SeriesSubtitles showId={item.id} isAdmin={localAdmin} onDetails={() => setSubsOpen(true)} /> : null}
      {isShow ? (
        <EpisodeSection key={item.id} show={item} season={search.season ?? null} pathname={pathname} />
      ) : null}

      {item.cast.length ? (
        <div className="mt-10">
          <Row title="Cast" testId="cast-row" inset="gutter">
            {item.cast.slice(0, 30).map((c) => (
              <RowItem key={`${c.personId}-${c.character}`} className="!w-[6.5rem] lg:!w-[8rem]">
                <ScopedLink to="/person/$id" params={{ id: String(c.personId) }} className="group block text-center">
                  <Artwork
                    image={c.profile}
                    alt=""
                    aspect="square"
                    sizes="128px"
                    width={240}
                    widths={[160, 240, 320]}
                    className="!rounded-pill transition-transform group-hover:scale-[1.03]"
                    fallback={<span className="text-xl font-semibold text-fg-2">{c.name.slice(0, 1)}</span>}
                  />
                  <p className="mt-2 line-clamp-2 text-sm font-medium">{c.name}</p>
                  {c.character ? <p className="line-clamp-2 text-xs text-fg-2">{c.character}</p> : null}
                </ScopedLink>
              </RowItem>
            ))}
          </Row>
        </div>
      ) : null}

      {item.kind === 'movie' || isShow ? <DetailExtras item={item} /> : null}

      <MediaInfoSheet item={item} open={infoOpen} onOpenChange={setInfoOpen} />
      {localAdmin ? <FixMatchDialog item={item} open={fixOpen} onOpenChange={setFixOpen} /> : null}
      {localAdmin ? <SubtitlesPanel item={item} open={subsOpen} onOpenChange={setSubsOpen} /> : null}
      {canSearch ? (
        <ReleaseSearchDialog
          open={releasesOpen}
          onOpenChange={setReleasesOpen}
          target={{ kind: isShow ? 'show' : 'movie', tmdbId: item.tmdbId!, title: item.title, year: item.year, seasons: item.seasons.map((x) => x.seasonNumber) }}
        />
      ) : null}
    </article>
  );
}

function CrewLinks({ people }: { people: PersonCredit[] }) {
  const unique = onePerPerson(people);
  return (
    <>
      {unique.map((p, i) => (
        <span key={p.personId}>
          {i > 0 ? ', ' : ''}
          <ScopedLink to="/person/$id" params={{ id: String(p.personId) }} className="text-fg-0 hover:text-accent-text">
            {p.name}
          </ScopedLink>
        </span>
      ))}
    </>
  );
}

function DetailSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading">
      <Skeleton className="absolute inset-x-0 top-0 h-[60vh] !rounded-none" />
      <div className="page-x relative pt-[42vh] lg:pt-[34vh]">
        <Skeleton className="mb-4 h-14 w-72" />
        <Skeleton className="mb-3 h-4 w-60" />
        <Skeleton className="mb-6 h-4 w-40" />
        <div className="flex gap-2.5">
          <Skeleton className="h-12 w-40 !rounded-pill" />
          <Skeleton className="size-12 !rounded-pill" />
          <Skeleton className="size-12 !rounded-pill" />
          <Skeleton className="size-12 !rounded-pill" />
        </div>
        <Skeleton className="mt-6 h-4 w-full max-w-2xl" />
        <Skeleton className="mt-2 h-4 w-5/6 max-w-xl" />
      </div>
    </div>
  );
}

/**
 * A secondary title action: an icon with its name under it on phones (one row under Play),
 * an icon-and-name pill from sm up.
 */
const ActionButton = forwardRef<
  HTMLButtonElement,
  { label: string; fullLabel: string; icon: React.ReactNode; pressed?: boolean; testId?: string } & React.ButtonHTMLAttributes<HTMLButtonElement>
>(function ActionButton({ label, fullLabel, icon, pressed, testId, className, ...rest }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      data-testid={testId}
      aria-label={fullLabel}
      title={fullLabel}
      aria-pressed={pressed}
      className={cn(
        'inline-flex min-w-16 flex-col items-center justify-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-fg-1 transition-colors hover:text-fg-0',
        'sm:h-12 sm:min-w-0 sm:flex-row sm:gap-2 sm:rounded-pill sm:border sm:border-line-2 sm:px-4 sm:text-sm sm:glass sm:hover:bg-bg-3',
        className,
      )}
      {...rest}
    >
      {icon}
      <span>{label}</span>
    </button>
  );
});
