/**
 * Info page for a film or show that isn't in a library (watchlist "Not in library" cards):
 * the same layout as a library title, from TMDB. Once the title turns up in a library it
 * hands over to the library page.
 */
import { Link, Navigate, useParams } from '@tanstack/react-router';
import { BackButton } from '@/components/shell/BackButton';
import { Bookmark, BookmarkCheck, Download, ExternalLink, Play, Server } from 'lucide-react';
import { useState } from 'react';
import { cn } from '@/lib/cn';
import { Button, buttonClass } from '@/components/ui/Button';
import { formatRuntime, plural } from '@/lib/format';
import { useDocumentTitle, useImageOk } from '@/lib/hooks';
import { toast } from '@/lib/toast';
import { useTmdbTitle, useToggleWanted } from '@/queries/discover';
import { ErrorState, Skeleton } from '@/components/ui/States';
import { DownloadStatus } from '@/components/downloads/DownloadStatus';
import { ReleaseSearchDialog } from '@/components/downloads/ReleaseSearchDialog';
import { useMe } from '@/queries/auth';
import { TrailerButton } from '@/components/Trailer';
import { useDownloadFor, useDownloadsReady } from '@/queries/downloads';
import { useOpenSource, usePlayBest, useTitleSources } from '@/queries/sources';

export function TitlePage() {
  const { kind, tmdbId } = useParams({ strict: false }) as { kind: string; tmdbId: string };
  const k = kind === 'show' ? 'show' : 'movie';
  const q = useTmdbTitle(k, Number(tmdbId));
  useDocumentTitle(q.data?.title);
  if (q.isPending) return <TitleSkeleton />;
  if (q.isError)
    return (
      <div className="page-x pt-[calc(var(--safe-top)+2rem)] lg:pt-12">
        <h1 className="sr-only">Details</h1>
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </div>
    );
  const t = q.data;
  if (t.inLibraryItemId) return <Navigate to={t.kind === 'show' ? '/show/$id' : '/movie/$id'} params={{ id: String(t.inLibraryItemId) }} replace />;
  return <Title t={t} />;
}

function Title({ t }: { t: NonNullable<ReturnType<typeof useTmdbTitle>['data']> }) {
  const toggle = useToggleWanted();
  const me = useMe();
  const isAdmin = !!me.data?.isAdmin;
  const canSearch = useDownloadsReady(isAdmin);
  const downloads = useDownloadFor(t.kind, t.tmdbId);
  const [releasesOpen, setReleasesOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const logo = useImageOk(t.logoUrl);
  const meta = [
    t.year,
    t.kind === 'show' ? (t.seasonCount ? plural(t.seasonCount, 'season') : 'TV') : formatRuntime(t.runtimeMin),
    t.certification,
    t.genres.slice(0, 3).join(', '),
    t.rating ? `★ ${t.rating.toFixed(1)}` : null,
  ].filter(Boolean);
  const onWatchlist = t.wanted;
  // Joined libraries: a title only a friend has (a Trending card, say) plays from their copy.
  const copies = useTitleSources(t).data ?? [];
  const playBest = usePlayBest();
  const openSource = useOpenSource();
  const where = copies.length === 1 ? copies[0]!.serverName : null;
  const badge = copies.some((s) => s.serverId === null) ? 'In library' : where ? `On ${where}` : 'On friends’ servers';
  const playCopy = () => (copies.length === 1 ? openSource(t.kind, copies[0]!) : void playBest({ id: copies[0]!.itemId, kind: t.kind }, copies));
  const flip = () =>
    toggle.mutate(
      { add: !onWatchlist, input: { kind: t.kind, tmdbId: t.tmdbId, title: t.title, year: t.year, overview: t.overview, posterPath: t.posterPath } },
      { onSuccess: () => toast({ title: onWatchlist ? 'Removed from Watchlist' : 'Added to Watchlist', description: t.title }) },
    );
  return (
    <article data-testid="tmdb-title" className="relative lg:-mt-[var(--topnav-h)]">
      <BackButton />
      <div className="absolute inset-x-0 top-0 -z-0 h-[72vh] max-h-[52rem] min-h-[26rem] overflow-hidden lg:h-[100svh] lg:max-h-none" aria-hidden>
        <div className="hero-art absolute inset-0 bg-bg-2">
          {t.backdropUrl ?? t.posterUrl ? (
            <img src={t.backdropUrl ?? t.posterUrl!} alt="" referrerPolicy="no-referrer" fetchPriority="high" className="size-full object-cover object-top" />
          ) : null}
        </div>
        <div className="hero-scrim absolute inset-0" />
        <div className="hero-fade absolute inset-x-0 bottom-0 h-[60%]" />
      </div>

      {/* Large screens: the title, synopsis and credits fill the first screen and sit at
          its bottom; cast and the rest start below the fold. */}
      <div className="page-x relative pt-[42vh] lg:flex lg:min-h-[100svh] lg:flex-col lg:justify-end lg:pt-[calc(var(--topnav-h)+6rem)] lg:pb-12">
        <div className="max-w-3xl">
          {t.logoUrl && logo.ok ? (
            <h1 data-testid="detail-title" className="mb-4">
              <img
                src={t.logoUrl}
                onError={logo.onError}
                alt={t.title}
                referrerPolicy="no-referrer"
                className="h-auto max-h-28 w-auto max-w-[80%] object-contain object-left drop-shadow-[0_2px_16px_rgba(0,0,0,0.6)] lg:max-h-40"
              />
            </h1>
          ) : (
            <h1 data-testid="detail-title" className="mb-3 text-3xl font-bold tracking-tight drop-shadow sm:text-4xl">
              {t.title}
            </h1>
          )}
          <p className="text-base text-fg-1">{meta.join(' · ')}</p>
          <span className="glass mt-3 inline-flex items-center gap-1 rounded-xs border border-line-2 px-1.5 py-0.5 text-2xs font-semibold uppercase tracking-wider text-fg-0">
            {copies.length ? (
              <>
                <Server className="size-3" aria-hidden /> {badge}
              </>
            ) : (
              'Not in library'
            )}
          </span>

          <div className="mt-5 flex flex-wrap items-center gap-2.5">
            {copies.length ? (
              <Button data-testid="title-friend-copy" onClick={playCopy} variant="primary" size="lg" className="min-w-[10rem]" icon={<Play className="size-5 fill-current" />}>
                {t.kind === 'show' ? (where ? `Open on ${where}` : 'Open') : 'Play'}
              </Button>
            ) : null}
            <Button
              data-testid="wanted-toggle"
              onClick={flip}
              aria-pressed={onWatchlist}
              variant={onWatchlist || copies.length ? 'glass' : 'primary'}
              size="lg"
              className="min-w-[10rem]"
              icon={onWatchlist ? <BookmarkCheck className="size-5" /> : <Bookmark className="size-5" />}
            >
              {onWatchlist ? 'Remove from Watchlist' : 'Add to Watchlist'}
            </Button>
            {t.kind === 'movie' ? <TrailerButton tmdbId={t.tmdbId} title={t.title} look="glass" /> : null}
            {canSearch ? (
              <Button data-testid="search-releases" onClick={() => setReleasesOpen(true)} variant="glass" size="lg" icon={<Download className="size-5" />}>
                Search for releases
              </Button>
            ) : null}
            <a
              href={`https://www.themoviedb.org/${t.kind === 'movie' ? 'movie' : 'tv'}/${t.tmdbId}`}
              target="_blank"
              rel="noreferrer noopener"
              className={buttonClass({ variant: 'glass', size: 'lg' })}
            >
              <ExternalLink className="size-5" /> TMDB
            </a>
          </div>

          <DownloadStatus downloads={downloads.filter((d) => d.state !== 'completed')} isAdmin={isAdmin} />

          {t.tagline ? <p className="mt-6 text-lg font-medium text-fg-0 italic">{t.tagline}</p> : null}
          {t.overview ? (
            <p className={cn('mt-3 max-w-2xl text-base leading-relaxed text-fg-1', !expanded && 'line-clamp-4')} onClick={() => setExpanded(true)}>
              {t.overview}
            </p>
          ) : null}
          {t.credit ? (
            <p className="mt-3 text-sm text-fg-2">
              {t.kind === 'movie' ? 'Directed by' : 'Created by'} <span className="text-fg-1">{t.credit}</span>
            </p>
          ) : null}
        </div>
      </div>

      {/* Cast runs edge to edge, like the rows on a library title's page. */}
      {t.cast.length ? (
        <section className="relative mt-10 pb-12" aria-labelledby="tmdb-cast">
          <h2 id="tmdb-cast" className="page-gutter mb-3 text-xl font-semibold">
            Cast
          </h2>
          <ul className="no-scrollbar page-gutter flex gap-4 overflow-x-auto">
            {t.cast.map((c) => (
              <li key={`${c.tmdbId}-${c.character}`} className="w-24 shrink-0 text-center">
                <div className="mx-auto mb-2 size-24 overflow-hidden rounded-pill bg-bg-3">
                  {c.profileUrl ? <img src={c.profileUrl} alt="" loading="lazy" referrerPolicy="no-referrer" className="size-full object-cover" /> : null}
                </div>
                <p className="truncate text-sm font-medium">{c.name}</p>
                {c.character ? <p className="truncate text-xs text-fg-2">{c.character}</p> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <div className="pb-12" />
      )}
      <p className="page-x relative pb-10 text-sm text-fg-2">
        <Link to="/lists" search={{ tab: 'watchlist' }} className="hover:text-fg-0">
          ← Watchlist
        </Link>
      </p>
      {canSearch ? (
        <ReleaseSearchDialog
          open={releasesOpen}
          onOpenChange={setReleasesOpen}
          target={{
            kind: t.kind,
            tmdbId: t.tmdbId,
            title: t.title,
            year: t.year,
            seasons: t.seasonCount ? Array.from({ length: t.seasonCount }, (_, i) => i + 1) : [],
          }}
        />
      ) : null}
    </article>
  );
}

function TitleSkeleton() {
  return (
    <div className="page-x pt-[42vh] lg:pt-[34vh]" aria-hidden>
      <Skeleton className="mb-4 h-16 w-72" />
      <Skeleton className="mb-5 h-4 w-56" />
      <Skeleton className="h-12 w-48 rounded-pill" />
    </div>
  );
}
