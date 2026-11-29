/** Touch pull-to-refresh for the top of a page (coarse pointers only; no-op with a mouse). */
import { RotateCw } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

const THRESHOLD = 72;

export function PullToRefresh({ onRefresh, children }: { onRefresh: () => Promise<unknown>; children: ReactNode }) {
  const [pull, setPull] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const start = useRef<number | null>(null);
  const pullRef = useRef(0);
  const refreshRef = useRef(onRefresh);
  refreshRef.current = onRefresh;

  useEffect(() => {
    if (!window.matchMedia?.('(pointer: coarse)').matches) return;
    const onStart = (e: TouchEvent) => {
      if (window.scrollY <= 0 && e.touches.length === 1) start.current = e.touches[0]!.clientY;
    };
    const onMove = (e: TouchEvent) => {
      if (start.current == null) return;
      const dy = e.touches[0]!.clientY - start.current;
      if (dy <= 0 || window.scrollY > 0) {
        pullRef.current = 0;
        setPull(0);
        return;
      }
      const damped = Math.min(120, dy * 0.5);
      pullRef.current = damped;
      setPull(damped);
    };
    const onEnd = () => {
      if (start.current == null) return;
      start.current = null;
      if (pullRef.current >= THRESHOLD) {
        setRefreshing(true);
        setPull(THRESHOLD);
        void refreshRef.current().finally(() => {
          setRefreshing(false);
          setPull(0);
        });
      } else {
        setPull(0);
      }
      pullRef.current = 0;
    };
    window.addEventListener('touchstart', onStart, { passive: true });
    window.addEventListener('touchmove', onMove, { passive: true });
    window.addEventListener('touchend', onEnd);
    window.addEventListener('touchcancel', onEnd);
    return () => {
      window.removeEventListener('touchstart', onStart);
      window.removeEventListener('touchmove', onMove);
      window.removeEventListener('touchend', onEnd);
      window.removeEventListener('touchcancel', onEnd);
    };
  }, []);

  return (
    <>
      <div
        aria-hidden={!refreshing}
        className="pointer-events-none fixed inset-x-0 top-[calc(var(--safe-top)+0.5rem)] z-30 flex justify-center"
        style={{ opacity: Math.min(1, pull / THRESHOLD), transform: `translateY(${pull * 0.6}px)` }}
      >
        <span className="glass grid size-9 place-items-center rounded-pill border border-line-2">
          <RotateCw
            className={cn('size-4 text-fg-0', refreshing && 'animate-spin')}
            style={refreshing ? undefined : { transform: `rotate(${pull * 3}deg)` }}
          />
          {refreshing ? <span className="sr-only">Refreshing</span> : null}
        </span>
      </div>
      <div style={pull ? { transform: `translateY(${pull * 0.4}px)` } : undefined} className={cn(!pull && 'transition-transform duration-[var(--dur-base)]')}>
        {children}
      </div>
    </>
  );
}
