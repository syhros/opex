import { Check, Star, Users } from 'lucide-react';
import type { ItemSummary, TechBadges } from '@opex/shared';
import { cn } from '@/lib/cn';

export function ProgressBar({ value, className, label }: { value: number; className?: string; label?: string }) {
  const pct = Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <div
      className={cn('h-1 overflow-hidden rounded-pill bg-white/25', className)}
      role="progressbar"
      aria-label={label ?? 'Progress'}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
    >
      <div className="h-full rounded-pill bg-accent" style={{ width: `${pct}%` }} />
    </div>
  );
}

export function WatchedTick({ className }: { className?: string }) {
  return (
    <span
      className={cn('grid size-6 place-items-center rounded-pill bg-accent text-accent-fg shadow', className)}
      role="img"
      aria-label="Watched"
    >
      <Check className="size-3.5" strokeWidth={3} />
    </span>
  );
}

export function CountBadge({ count, className }: { count: number; className?: string }) {
  return (
    <span
      className={cn('tabular min-w-6 rounded-pill bg-accent px-1.5 py-0.5 text-center text-2xs font-bold text-accent-fg shadow', className)}
      aria-label={`${count} unwatched`}
    >
      {count > 99 ? '99+' : count}
    </span>
  );
}

/** TMDB rating, "★ 8.2", on a poster: the New tag's glass box, with a star. */
export function RatingBadge({ rating, className }: { rating: number; className?: string }) {
  return (
    <span
      data-testid="rating-badge"
      className={cn(
        'glass tabular inline-flex items-center gap-1 rounded-xs border border-line-2 px-1.5 py-0.5 text-2xs font-semibold tracking-wider text-fg-0',
        className,
      )}
      aria-label={`Rated ${rating.toFixed(1)} out of 10`}
      title="TMDB rating"
    >
      <Star className="size-2.5 fill-current text-accent-text" aria-hidden strokeWidth={0} />
      {rating.toFixed(1)}
    </span>
  );
}

export function NewBadge({ className }: { className?: string }) {
  return (
    <span className={cn('glass rounded-xs border border-line-2 px-1.5 py-0.5 text-2xs font-semibold uppercase tracking-wider text-fg-0', className)}>
      New
    </span>
  );
}

/** A friend's title in a joined library: whose server it plays from. */
export function FriendBadge({ name, className }: { name: string; className?: string }) {
  return (
    <span
      className={cn('glass grid size-6 place-items-center rounded-full border border-line-2 text-fg-0', className)}
      title={`From ${name}’s server`}
      aria-label={`From ${name}’s server`}
      data-testid="friend-badge"
    >
      <Users className="size-3.5" aria-hidden />
    </span>
  );
}

/**
 * Corner badges for a poster: the friend badge or New, then the rating (top left), and the
 * watched tick (top right). `rating={false}` leaves the rating off (Recently added). New shows
 * only where `showNew` asks for it (Home rows).
 */
export function CardBadges({ item, rating = true, showNew = false }: { item: ItemSummary; rating?: boolean; showNew?: boolean }) {
  const watched = item.state?.watched;
  const isNew = showNew && !item.remote && item.isNew && !watched && !(item.state && item.state.positionS > 0);
  const showRating = rating && (item.kind === 'movie' || item.kind === 'show') && !!item.rating;
  return (
    <>
      {item.remote || isNew || showRating ? (
        <div className="absolute top-2 left-2 flex items-center gap-1">
          {item.remote ? <FriendBadge name={item.remote.serverName} /> : isNew ? <NewBadge /> : null}
          {showRating ? <RatingBadge rating={item.rating!} /> : null}
        </div>
      ) : null}
      {watched ? <WatchedTick className="absolute top-2 right-2" /> : null}
    </>
  );
}

export function TechBadgeList({ badges, className }: { badges: TechBadges; className?: string }) {
  const list = [
    badges.resolution,
    badges.hdr,
    badges.atmos ? 'Atmos' : badges.audio,
    badges.atmos && badges.audio ? badges.audio : null,
    badges.cc ? 'CC' : null,
    badges.sdh ? 'SDH' : null,
  ].filter((b): b is string => !!b);
  if (list.length === 0) return null;
  return (
    <ul className={cn('flex flex-wrap items-center gap-1.5', className)} aria-label="Technical details">
      {list.map((b) => (
        <li key={b} className="rounded-xs border border-line-3 px-1.5 py-px text-2xs font-semibold tracking-wide text-fg-1">
          {b}
        </li>
      ))}
    </ul>
  );
}
