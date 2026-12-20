/** Seek bar with buffered range, chapter ticks and trickplay sprite previews. */
import type { Chapter, TrickplayInfo } from '@opex/shared';
import { useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { formatClock } from '@/lib/format';
import { trickplayTile } from '@/lib/trickplay';

interface Props {
  current: number;
  duration: number;
  buffered: number;
  chapters: Chapter[];
  trickplay: TrickplayInfo | null;
  onSeek: (t: number) => void;
  onScrubbing?: (active: boolean) => void;
  skipBackS: number;
  skipForwardS: number;
}

export function Scrubber({ current, duration, buffered, chapters, trickplay, onSeek, onScrubbing, skipBackS, skipForwardS }: Props) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const d = duration > 0 ? duration : 0;
  const shown = drag ?? current;
  const pct = d ? (shown / d) * 100 : 0;
  const bufPct = d ? Math.min(100, (buffered / d) * 100) : 0;

  const timeAt = (clientX: number) => {
    const el = trackRef.current;
    if (!el || !d) return 0;
    const r = el.getBoundingClientRect();
    return Math.min(d, Math.max(0, ((clientX - r.left) / r.width) * d));
  };

  const preview = drag ?? hover;
  const tile = preview != null && trickplay ? trickplayTile(trickplay, preview) : null;
  const chapter = preview != null ? chapters.find((c) => preview >= c.start && preview < c.end) : null;
  const previewPct = preview != null && d ? (preview / d) * 100 : 0;

  return (
    <div className="relative">
      {preview != null && d ? (
        <div
          className="pointer-events-none absolute bottom-6 z-10 flex -translate-x-1/2 flex-col items-center gap-1"
          style={{ left: `clamp(5rem, ${previewPct}%, calc(100% - 5rem))` }}
          aria-hidden
        >
          {tile ? (
            <div
              className="overflow-hidden rounded-md border border-white/30 shadow-pop"
              style={{
                width: tile.width,
                height: tile.height,
                maxWidth: '40vw',
                backgroundImage: `url(${tile.url})`,
                backgroundPosition: `${tile.x}px ${tile.y}px`,
                backgroundSize: `${tile.sheetWidth}px ${tile.sheetHeight}px`,
              }}
            />
          ) : null}
          <span className="tabular rounded-xs bg-black/75 px-1.5 py-0.5 text-xs font-semibold text-white">
            {chapter?.title ? `${chapter.title} · ` : ''}
            {formatClock(preview)}
          </span>
        </div>
      ) : null}
      <div
        ref={trackRef}
        data-testid="player-scrubber"
        role="slider"
        tabIndex={0}
        aria-label="Seek"
        aria-valuemin={0}
        aria-valuemax={Math.round(d)}
        aria-valuenow={Math.round(shown)}
        aria-valuetext={`${formatClock(shown)} of ${formatClock(d)}`}
        className="group/scrub relative flex h-6 cursor-pointer touch-none items-center outline-none [@media(pointer:coarse)]:-my-2 [@media(pointer:coarse)]:h-10"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          const t = timeAt(e.clientX);
          setDrag(t);
          onScrubbing?.(true);
        }}
        onPointerMove={(e) => {
          const t = timeAt(e.clientX);
          if (drag != null) setDrag(t);
          else if (e.pointerType === 'mouse') setHover(t);
        }}
        onPointerUp={(e) => {
          if (drag != null) {
            onSeek(timeAt(e.clientX));
            setDrag(null);
            onScrubbing?.(false);
          }
        }}
        onPointerCancel={() => {
          setDrag(null);
          onScrubbing?.(false);
        }}
        onPointerLeave={() => setHover(null)}
        onKeyDown={(e) => {
          const step = e.shiftKey ? 60 : 10;
          if (e.key === 'ArrowLeft') onSeek(Math.max(0, current - (e.shiftKey ? step : skipBackS)));
          else if (e.key === 'ArrowRight') onSeek(Math.min(d, current + (e.shiftKey ? step : skipForwardS)));
          else if (e.key === 'Home') onSeek(0);
          else if (e.key === 'End') onSeek(Math.max(0, d - 1));
          else return;
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        <div className={cn('relative h-1 w-full overflow-hidden rounded-pill bg-white/25 transition-[height] duration-[var(--dur-fast)]', (drag != null || hover != null) && 'h-1.5', 'group-hover/scrub:h-1.5 group-focus-visible/scrub:h-1.5')}>
          <div className="absolute inset-y-0 left-0 bg-white/35" style={{ width: `${bufPct}%` }} />
          <div className="absolute inset-y-0 left-0 bg-accent" style={{ width: `${pct}%` }} />
          {d
            ? chapters
                .filter((c) => c.start > 1)
                .map((c) => <span key={c.start} className="absolute inset-y-0 w-0.5 bg-black/60" style={{ left: `${(c.start / d) * 100}%` }} />)
            : null}
        </div>
        <span
          className={cn('absolute size-3.5 -translate-x-1/2 rounded-pill bg-white shadow transition-transform duration-[var(--dur-fast)]', drag != null ? 'scale-125' : 'scale-0 group-hover/scrub:scale-100 group-focus-visible/scrub:scale-100 max-lg:scale-100')}
          style={{ left: `${pct}%` }}
        />
      </div>
    </div>
  );
}
