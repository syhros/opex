import { ArrowDown, Play } from 'lucide-react';
import type { ItemSummary } from '@opex/shared';
import { memo, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { useItemDownload } from '@/queries/downloads';
import { imageUrl } from '@/lib/images';
import { useImageOk } from '@/lib/hooks';
import { ItemScope } from './ItemScope';
import { continueLabel, episodeCode, isInProgress, plural } from '@/lib/format';
import { Artwork, TitleFallback } from './Artwork';
import { CardBadges, NewBadge, ProgressBar, WatchedTick } from './Bits';
import { ItemContextMenu, QuickActions } from './ItemActions';
import { ItemLink } from './ItemLink';

export const POSTER_SIZES = '(min-width: 1536px) 208px, (min-width: 1280px) 192px, (min-width: 1024px) 176px, (min-width: 640px) 152px, 31vw';
export const LANDSCAPE_SIZES = '(min-width: 1280px) 340px, (min-width: 1024px) 300px, (min-width: 640px) 280px, 76vw';

interface PosterCardProps {
  item: ItemSummary;
  className?: string;
  priority?: boolean;
  /** Dim + "Finished" badge (watchlist). */
  finished?: boolean;
  /** Hide title/year text. */
  bare?: boolean;
  subtitle?: string;
  /** Leave the rating badge off (Recently added). */
  noRating?: boolean;
  /** Mark titles added in the last week as New. Home only: in a library grid it's on nearly every poster after a scan. */
  showNew?: boolean;
  /** Fade the poster in as it loads (off in the library grid, see Artwork). */
  fade?: boolean;
}

/**
 * A friend's title (joined libraries) opens, plays and loads artwork through their server. Its
 * actions go there too (watched), or stay yours (watchlist); playlists aren't offered.
 */
function CardFrame({ item, children }: { item: ItemSummary; children: ReactNode }) {
  return (
    <ItemScope item={item}>
      <ItemContextMenu item={item}>{children}</ItemContextMenu>
    </ItemScope>
  );
}

export const PosterCard = memo(function PosterCard({ item, className, priority, finished, bare, subtitle, noRating, showNew, fade }: PosterCardProps) {
  const inProgress = isInProgress(item);
  const download = useItemDownload(item);
  const dl = item.remote ? null : download;
  return (
    <CardFrame item={item}>
      <div
        data-testid="poster-card"
        data-item-id={item.id}
        data-downloading={dl ? '' : undefined}
        className={cn('group no-callout relative min-w-0', className)}
      >
        {/* The hover grow is on the whole poster, so the quick-action gradient grows with it. */}
        <div
          className={cn(
            'relative transition-transform duration-[var(--dur-base)] ease-out lg:group-hover:scale-[1.02]',
            finished && 'opacity-55',
            dl && !dl.canWatch && 'opacity-60 grayscale-[35%]',
          )}
        >
          <ItemLink item={item} aria-label={[item.title, item.year].filter(Boolean).join(', ')} className="block rounded-md ring-line-2 group-hover:ring-1">
            <Artwork
              image={item.poster}
              alt=""
              aspect="poster"
              sizes={POSTER_SIZES}
              priority={priority}
              fade={fade}
              fallback={<TitleFallback title={item.title} year={item.year} />}
              className="shadow-card"
            />
            <CardBadges item={item} rating={!noRating} showNew={showNew} />
            {dl ? (
              <DownloadingStrip progress={dl.progress} />
            ) : inProgress ? (
              <ProgressBar value={item.state!.progress} className="absolute inset-x-2 bottom-2" />
            ) : null}
          </ItemLink>
          <QuickActions item={item} />
          {finished ? (
            <span className="glass absolute bottom-2 left-2 rounded-xs border border-line-2 px-1.5 py-0.5 text-2xs font-semibold uppercase tracking-wide">
              Finished
            </span>
          ) : null}
        </div>
        {bare ? null : (
          <div className="mt-2 min-w-0 px-0.5">
            <p className="truncate text-sm font-medium text-fg-0">{item.title}</p>
            <p className="truncate text-xs text-fg-2">{subtitle ?? posterSubtitle(item)}</p>
          </div>
        )}
      </div>
    </CardFrame>
  );
});

/** Bottom of a poster while the title downloads: "↓ 37%" over a thin bar. */
function DownloadingStrip({ progress }: { progress: number }) {
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 rounded-b-md bg-gradient-to-t from-black/80 to-transparent px-2 pt-6 pb-2">
      <p className="tabular mb-1 flex items-center gap-1 text-2xs font-semibold text-white">
        <ArrowDown className="size-3" aria-hidden />
        Downloading {Math.floor(progress * 100)}%
      </p>
      <div className="h-1 overflow-hidden rounded-pill bg-white/25" role="progressbar" aria-label="Download progress" aria-valuenow={Math.round(progress * 100)}>
        <div className="h-full rounded-pill bg-accent transition-[width] duration-500" style={{ width: `${Math.max(0.02, Math.min(1, progress)) * 100}%` }} />
      </div>
    </div>
  );
}

function posterSubtitle(item: ItemSummary): string {
  if (item.kind === 'show' && item.episodeCount) {
    return [item.seasonCount ? plural(item.seasonCount, 'season') : null, plural(item.episodeCount, 'episode')].filter(Boolean).join(' · ');
  }
  if (item.kind === 'episode') return [item.showTitle, episodeCode(item.seasonNumber, item.episodeNumber)].filter(Boolean).join(' · ');
  return item.year ? String(item.year) : item.kind === 'show' ? 'TV' : '';
}

interface LandscapeCardProps {
  item: ItemSummary;
  className?: string;
  /** Tap plays immediately (Continue Watching). */
  play?: boolean;
  onRemove?: () => void;
  title?: string;
  subtitle?: string;
  badge?: string;
  priority?: boolean;
  selected?: boolean;
  /** Render without the link (edit mode). */
  onSelect?: () => void;
  /** Splash style: the title's backdrop with its logo on it (like the hero). */
  splash?: boolean;
}

export const LandscapeCard = memo(function LandscapeCard({
  item,
  className,
  play,
  onRemove,
  title,
  subtitle,
  badge,
  priority,
  selected,
  onSelect,
  splash,
}: LandscapeCardProps) {
  const inProgress = isInProgress(item);
  const image = splash ? (item.backdrop ?? item.still ?? item.poster) : (item.still ?? item.backdrop ?? item.poster);
  const logo = splash ? item.logo : null;
  const logoOk = useImageOk(logo ? imageUrl(logo.id, 480, 'webp', item.remote ? item.remote.serverId : undefined) : null);
  const heading = title ?? (item.kind === 'episode' ? (item.showTitle ?? item.title) : item.title);
  const sub = subtitle ?? continueLabel(item);
  const art = (
    <>
      <Artwork
        image={image}
        alt=""
        aspect="landscape"
        sizes={LANDSCAPE_SIZES}
        priority={priority}
        widths={[320, 480, 640, 960]}
        fallback={<TitleFallback title={heading} />}
      />
      <div className={cn('pointer-events-none absolute inset-0 rounded-md bg-gradient-to-t from-black/60 via-transparent to-transparent', logo && 'bg-gradient-to-tr from-black/75 via-black/10')} />
      {logo && logoOk.ok ? (
        <img
          src={imageUrl(logo.id, 480, 'webp', item.remote ? item.remote.serverId : undefined)}
          onError={logoOk.onError}
          alt=""
          loading="lazy"
          decoding="async"
          className="pointer-events-none absolute bottom-[14%] left-[6%] h-auto max-h-[34%] w-auto max-w-[58%] object-contain object-left-bottom drop-shadow-[0_2px_10px_rgba(0,0,0,0.6)]"
        />
      ) : null}
      {play ? (
        <span className="glass absolute top-1/2 left-1/2 grid size-11 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-pill border border-white/20 text-white opacity-0 transition-opacity duration-[var(--dur-fast)] group-hover:opacity-100 group-focus-within:opacity-100">
          <Play className="size-5 translate-x-px fill-current" />
        </span>
      ) : null}
      {badge ? <NewBadge className="absolute top-2 left-2" /> : null}
      {item.state?.watched && !inProgress ? <WatchedTick className="absolute top-2 right-2" /> : null}
      {inProgress ? <ProgressBar value={item.state!.progress} className="absolute inset-x-3 bottom-2.5" /> : null}
      {onSelect ? (
        <span
          className={cn(
            'absolute top-2 right-2 grid size-7 place-items-center rounded-pill border-2 border-white text-xs font-bold',
            selected ? 'bg-accent text-accent-fg' : 'bg-black/40',
          )}
          aria-hidden
        >
          {selected ? '✓' : ''}
        </span>
      ) : null}
    </>
  );
  const body = (
    <div data-testid="landscape-card" data-item-id={item.id} className={cn('group no-callout relative min-w-0', className)}>
      {onSelect ? (
        <button
          type="button"
          onClick={onSelect}
          aria-pressed={selected}
          aria-label={`Select ${heading}`}
          className={cn('relative block w-full rounded-md', selected && 'ring-2 ring-accent')}
        >
          {art}
        </button>
      ) : (
        <ItemLink item={item} play={play} aria-label={[play ? 'Play' : null, heading, sub].filter(Boolean).join(', ')} className="relative block rounded-md">
          {art}
        </ItemLink>
      )}
      <div className="mt-2 min-w-0 px-0.5">
        {onSelect ? (
          <p className="truncate text-sm font-semibold text-fg-0">{heading}</p>
        ) : (
          // The title opens the info page (an episode's show, at its season); the artwork plays in Continue Watching.
          <ItemLink
            item={item.kind === 'episode' && item.showId ? { id: item.showId, kind: 'season', showId: item.showId, seasonNumber: item.seasonNumber } : item}
            className="block truncate text-sm font-semibold text-fg-0 hover:underline"
          >
            {heading}
          </ItemLink>
        )}
        <p className="truncate text-xs text-fg-2">{sub}</p>
      </div>
    </div>
  );
  if (onSelect) return <ItemScope item={item}>{body}</ItemScope>;
  return (
    <ItemScope item={item}>
      <ItemContextMenu item={item} onRemoveFromRow={onRemove}>
        {body}
      </ItemContextMenu>
    </ItemScope>
  );
});

export function PosterSkeleton({ className }: { className?: string }) {
  return (
    <div className={cn('min-w-0', className)} aria-hidden>
      <div className="skeleton aspect-[2/3] rounded-md" />
      <div className="skeleton mt-2 h-3.5 w-3/4" />
      <div className="skeleton mt-1.5 h-3 w-1/3" />
    </div>
  );
}

export function LandscapeSkeleton({ className }: { className?: string }) {
  return (
    <div className={cn('min-w-0', className)} aria-hidden>
      <div className="skeleton aspect-video rounded-md" />
      <div className="skeleton mt-2 h-3.5 w-2/3" />
      <div className="skeleton mt-1.5 h-3 w-1/2" />
    </div>
  );
}
