import { Link } from '@tanstack/react-router';
import { ListVideo, Play } from 'lucide-react';
import type { PlaylistCover as Cover, PlaylistSummary } from '@opex/shared';
import { cn } from '@/lib/cn';
import { imageSrcSet, imageUrl } from '@/lib/images';
import { episodeCode, formatDuration, plural } from '@/lib/format';
import { Artwork } from './Artwork';
import { ProgressBar } from './Bits';
import { LANDSCAPE_SIZES } from './Cards';

const MOSAIC_SIZES = '(min-width: 1024px) 110px, 24vw';
/** The Playlists tab grid: 3 across on desktop, 2 on tablets, 1 on phones. */
const LARGE_SIZES = '(min-width: 1024px) 31vw, (min-width: 640px) 48vw, 100vw';

/** A custom cover that is clearly wider than tall (a banner rather than a poster). */
export function isWideCover(cover: Cover): boolean {
  const c = cover.custom;
  return !!c?.width && !!c.height && c.width / c.height > 1.2;
}

/**
 * Custom cover, or an auto 2×2 mosaic of up to four posters (square). `natural`: show a custom
 * cover at its own shape (the playlist page) instead of cropping it to a square.
 */
export function PlaylistCover({
  cover,
  name,
  className,
  sizes = '(min-width: 1024px) 220px, 46vw',
  natural,
}: {
  cover: Cover;
  name: string;
  className?: string;
  sizes?: string;
  natural?: boolean;
}) {
  if (cover.custom) {
    const c = cover.custom;
    if (natural && c.width && c.height) {
      return (
        <div className={cn('overflow-hidden rounded-md', className)} style={{ aspectRatio: `${c.width} / ${c.height}` }}>
          <Artwork image={c} alt="" aspect="free" sizes={sizes} className="size-full" />
        </div>
      );
    }
    if (isWideCover(cover)) {
      // A banner in a square tile: show it whole over a blurred fill instead of cropping a
      // narrow slice out of it and blowing that up (which looked pixelated).
      return (
        <div className={cn('relative aspect-square overflow-hidden rounded-md bg-bg-2', className)}>
          <img src={imageUrl(c.id, 160)} alt="" aria-hidden className="absolute inset-0 size-full scale-110 object-cover opacity-60 blur-xl" />
          <img
            src={imageUrl(c.id, 640)}
            srcSet={imageSrcSet(c.id, [320, 480, 640, 960, 1280])}
            sizes={sizes}
            alt=""
            loading="lazy"
            decoding="async"
            className="relative size-full object-contain"
          />
        </div>
      );
    }
    return <Artwork image={c} alt="" aspect="square" sizes={sizes} className={className} />;
  }
  const tiles = cover.mosaic.slice(0, 4);
  if (tiles.length === 0) {
    return (
      <div className={cn('grid aspect-square place-items-center rounded-md bg-gradient-to-br from-bg-3 to-bg-1', className)} aria-hidden>
        <ListVideo className="size-1/4 text-fg-3" />
        <span className="sr-only">{name}</span>
      </div>
    );
  }
  if (tiles.length < 4) {
    return <Artwork image={tiles[0]} alt="" aspect="square" sizes={sizes} className={className} />;
  }
  return (
    <div className={cn('grid aspect-square grid-cols-2 grid-rows-2 gap-px overflow-hidden rounded-md bg-bg-0', className)}>
      {tiles.map((t) => (
        <Artwork key={t.id} image={t} alt="" aspect="free" sizes={MOSAIC_SIZES} widths={[160, 240, 320]} width={160} rounded={false} className="size-full" />
      ))}
    </div>
  );
}

/**
 * Wide (16:9) playlist card, like Continue Watching: the playlist's background and logo (else
 * those of what plays next), its name, and what Resume plays: "Resume: Loki" / "S2 E2 · 41m left".
 * The artwork resumes the playlist; the name opens it. `large` is the Playlists tab's grid
 * version: bigger type, plus the playlist's length.
 */
export function PlaylistWideCard({ playlist, className, large = false }: { playlist: PlaylistSummary; className?: string; large?: boolean }) {
  const next = playlist.next;
  const it = next?.item ?? null;
  const name = it ? (it.kind === 'episode' ? (it.showTitle ?? it.title) : it.title) : null;
  const verb = next?.started ? 'Resume' : playlist.watchedCount > 0 ? 'Next' : 'Start';
  const left = next ? Math.max(0, next.durationS - next.positionS) : 0;
  const detail = it
    ? [it.kind === 'episode' ? episodeCode(it.seasonNumber, it.episodeNumber, it.episodeEnd) : null, left > 0 ? (next!.started ? `${formatDuration(left)} left` : formatDuration(left)) : null]
        .filter(Boolean)
        .join(' · ')
    : playlist.itemCount
      ? 'All watched'
      : 'Empty';
  const progress = next?.started && next.durationS > 0 ? next.positionS / next.durationS : 0;
  const art = (
    <>
      <Artwork image={playlist.hero} alt="" aspect="landscape" sizes={large ? LARGE_SIZES : LANDSCAPE_SIZES} widths={[320, 480, 640, 960, 1280]} fallback={<PlaylistCover cover={playlist.cover} name={playlist.name} className="size-full" />} />
      <div className={cn('pointer-events-none absolute inset-0 rounded-md bg-gradient-to-t from-black/60 via-transparent to-transparent', playlist.heroLogo && 'bg-gradient-to-tr from-black/75 via-black/10')} />
      {playlist.heroLogo ? (
        <img
          src={imageUrl(playlist.heroLogo.id, large ? 640 : 480, 'webp')}
          alt=""
          loading="lazy"
          decoding="async"
          className="pointer-events-none absolute bottom-[14%] left-[6%] h-auto max-h-[34%] w-auto max-w-[58%] object-contain object-left-bottom drop-shadow-[0_2px_10px_rgba(0,0,0,0.6)]"
        />
      ) : null}
      <span className={cn('glass absolute top-1/2 left-1/2 grid -translate-x-1/2 -translate-y-1/2 place-items-center rounded-pill border border-white/20 text-white opacity-0 transition-opacity duration-[var(--dur-fast)] group-hover:opacity-100 group-focus-within:opacity-100', large ? 'size-14' : 'size-11')}>
        <Play className={cn('translate-x-px fill-current', large ? 'size-6' : 'size-5')} />
      </span>
      {progress > 0.01 ? <ProgressBar value={progress} className="absolute inset-x-3 bottom-2.5" /> : null}
    </>
  );
  return (
    <div data-testid="playlist-wide-card" className={cn('group no-callout relative min-w-0', className)}>
      {it ? (
        <Link
          to="/watch/$itemId"
          params={{ itemId: String(it.id) }}
          search={{ playlist: playlist.id }}
          aria-label={`${verb} ${playlist.name}: ${name}`}
          className="relative block rounded-md"
        >
          {art}
        </Link>
      ) : (
        <Link to="/playlist/$id" params={{ id: String(playlist.id) }} aria-label={playlist.name} className="relative block rounded-md">
          {art}
        </Link>
      )}
      <div className={cn('min-w-0 px-0.5', large ? 'mt-3' : 'mt-2')}>
        <Link to="/playlist/$id" params={{ id: String(playlist.id) }} className={cn('block truncate font-semibold text-fg-0 hover:underline', large ? 'text-base' : 'text-sm')}>
          {playlist.name}
        </Link>
        {name ? (
          <p className={cn('truncate text-fg-1', large ? 'text-sm' : 'text-xs')}>
            <span className="text-fg-2">{verb}:</span> {name}
          </p>
        ) : null}
        <p className={cn('truncate text-fg-2', large ? 'text-sm' : 'text-xs')}>
          {detail}
          {large && playlist.itemCount ? ` · ${plural(playlist.itemCount, 'item')}${playlist.watchedCount ? `, ${playlist.watchedCount} watched` : ''}` : ''}
        </p>
      </div>
    </div>
  );
}
