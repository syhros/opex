/**
 * The mini player's own controls, drawn over the video while the player is shrunk into a
 * small window (lib/miniPlayer.ts): play / pause, open full size, close and a progress line.
 * Drag the picture to move the window; drag a corner to resize it (16:9, the opposite corner
 * stays put). A tap or click without a drag opens it full size.
 */
import { Maximize2, Pause, PictureInPicture2, Play, X } from 'lucide-react';
import { useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { cn } from '@/lib/cn';
import { clampMiniWidth, type MiniPos } from '@/lib/miniPlayer';

type Corner = 'tl' | 'tr' | 'bl' | 'br';
const CORNERS: { id: Corner; className: string }[] = [
  { id: 'tl', className: 'top-0 left-0 cursor-nwse-resize' },
  { id: 'tr', className: 'top-0 right-0 cursor-nesw-resize' },
  { id: 'bl', className: 'bottom-0 left-0 cursor-nesw-resize' },
  { id: 'br', className: 'bottom-0 right-0 cursor-nwse-resize' },
];
/** Pointer travel before a press on the picture counts as a drag, not a click. */
const DRAG_SLOP = 5;

interface Gesture {
  kind: 'move' | Corner;
  x: number;
  y: number;
  rect: DOMRect;
  moved: boolean;
}

export function MiniPlayerControls({
  title,
  playing,
  shown,
  current,
  duration,
  error,
  getRect,
  onTogglePlay,
  onExpand,
  onPopOut,
  onClose,
  onMove,
  onResize,
  onGestureEnd,
}: {
  title: string;
  playing: boolean;
  /** Controls visible (hover / paused / just touched). */
  shown: boolean;
  current: number;
  duration: number;
  error: boolean;
  /** The mini window's box on screen. */
  getRect: () => DOMRect | null;
  onTogglePlay: () => void;
  onExpand: () => void;
  /** Desktop app: move the picture into a window of its own (absent: no button). */
  onPopOut?: () => void;
  onClose: () => void;
  /** New top-left corner (viewport px). */
  onMove: (pos: MiniPos) => void;
  onResize: (width: number) => void;
  /** A drag or resize finished: remember where the window is. */
  onGestureEnd: () => void;
}) {
  const gesture = useRef<Gesture | null>(null);
  const dragged = useRef(false);
  const btn = 'grid size-9 place-items-center rounded-pill text-white hover:bg-white/20 [&_svg]:size-[1.15rem]';
  const progress = duration > 0 ? Math.min(100, (current / duration) * 100) : 0;

  const start = (kind: Gesture['kind']) => (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    const rect = getRect();
    if (!rect) return;
    // No text selection or native drag from the press: either would take the pointer away
    // mid-drag (pointercancel). The click that follows a press without a drag still fires.
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    gesture.current = { kind, x: e.clientX, y: e.clientY, rect, moved: kind !== 'move' };
    dragged.current = false;
  };
  const move = (e: ReactPointerEvent<HTMLElement>) => {
    const g = gesture.current;
    if (!g) return;
    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;
    if (!g.moved && Math.hypot(dx, dy) < DRAG_SLOP) return;
    g.moved = true;
    dragged.current = true;
    const r = g.rect;
    if (g.kind === 'move') return onMove({ x: r.left + dx, y: r.top + dy });
    // Corner resize: grow away from the opposite corner, which stays where it was.
    const left = g.kind === 'tl' || g.kind === 'bl';
    const top = g.kind === 'tl' || g.kind === 'tr';
    const grow = Math.max(left ? -dx : dx, ((top ? -dy : dy) * 16) / 9);
    const w = clampMiniWidth(r.width + grow);
    const h = (w * 9) / 16;
    onResize(w);
    onMove({ x: left ? r.right - w : r.left, y: top ? r.bottom - h : r.top });
  };
  const end = () => {
    const g = gesture.current;
    gesture.current = null;
    if (g?.moved) onGestureEnd();
  };

  return (
    <div data-testid="mini-player-controls" className="absolute inset-0">
      {/* The picture: drag to move, click or tap to play or pause. Full size is its own button. */}
      <button
        type="button"
        data-testid="mini-player-surface"
        className="absolute inset-0 cursor-grab touch-none select-none active:cursor-grabbing"
        draggable={false}
        onDragStart={(e) => e.preventDefault()}
        onPointerDown={start('move')}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        onClick={() => {
          if (dragged.current) {
            dragged.current = false;
            return;
          }
          // Nothing to play after an error: full size is where it can be tried again.
          if (error) onExpand();
          else onTogglePlay();
        }}
        aria-label={error ? `Open ${title || 'the player'} full size` : `${playing ? 'Pause' : 'Play'} ${title}`.trim()}
        title={error ? 'Drag to move · click to open full size' : 'Drag to move · click to play or pause'}
      />
      {/* Resize from any corner: invisible grab zones, the cursor shows them. Under
          the buttons, so a click near a corner still reaches Close. */}
      {CORNERS.map((c) => (
        <div
          key={c.id}
          aria-hidden
          data-testid={`mini-player-resize-${c.id}`}
          className={cn('absolute size-4 touch-none', c.className)}
          onPointerDown={start(c.id)}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={end}
        />
      ))}
      <div className={cn('pointer-events-none absolute inset-0 transition-opacity duration-[var(--dur-base)]', shown || error ? 'opacity-100' : 'opacity-0')}>
        <div className="absolute inset-0 bg-[linear-gradient(to_bottom,rgba(0,0,0,0.6),transparent_40%,transparent_60%,rgba(0,0,0,0.6))]" />
        <p className={cn('absolute top-2.5 left-3 truncate text-xs font-semibold text-white/90', onPopOut ? 'right-31' : 'right-22')}>{title}</p>
        <div className="pointer-events-auto absolute top-1 right-1 flex">
          {onPopOut ? (
            <button type="button" data-testid="mini-player-pop-out" className={btn} onClick={onPopOut} aria-label="Pop out the player" title="Pop out: on top of other windows">
              <PictureInPicture2 />
            </button>
          ) : null}
          <button type="button" data-testid="mini-player-expand" className={btn} onClick={onExpand} aria-label="Open full size" title="Open full size">
            <Maximize2 />
          </button>
          <button type="button" data-testid="mini-player-close" className={btn} onClick={onClose} aria-label="Close player" title="Close">
            <X />
          </button>
        </div>
        {error ? (
          <p className="absolute inset-x-3 top-1/2 -translate-y-1/2 text-center text-xs text-white/85" role="alert">
            This video didn’t play. Open it full size to try again.
          </p>
        ) : (
          <button
            type="button"
            data-testid="mini-player-play-pause"
            className="pointer-events-auto absolute top-1/2 left-1/2 grid size-12 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-pill bg-black/40 text-white backdrop-blur hover:bg-black/60"
            onClick={onTogglePlay}
            aria-label={playing ? 'Pause' : 'Play'}
          >
            {playing ? <Pause className="size-6 fill-white" /> : <Play className="size-6 translate-x-0.5 fill-white" />}
          </button>
        )}
      </div>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[3px] bg-white/20" aria-hidden>
        <div className="h-full bg-[var(--accent)]" style={{ width: `${progress}%` }} />
      </div>
    </div>
  );
}
