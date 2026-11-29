/**
 * Horizontal media row: native momentum scrolling + scroll-snap on touch, prev/next arrows on
 * hover for desktop pointers.
 */
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

interface RowProps {
  title: string;
  testId?: string;
  children: ReactNode;
  layout?: 'poster' | 'landscape';
  /** Right-aligned header action, e.g. a "See all" link. */
  action?: ReactNode;
  className?: string;
  /**
   * Where the row starts on a wide screen: with the page's centred content (default), or at the
   * left gutter (Home, where the artwork fills the screen).
   */
  inset?: 'content' | 'gutter';
}

export const ROW_ITEM = {
  poster: 'w-[31vw] max-w-[11rem] sm:w-[9.5rem] lg:w-[11rem] xl:w-[12rem] 2xl:w-[13rem]',
  landscape: 'w-[76vw] max-w-[22rem] sm:w-[17.5rem] lg:w-[18.75rem] xl:w-[21.25rem]',
};

export function Row({ title, testId, children, layout = 'poster', action, className, inset = 'content' }: RowProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [canPrev, setCanPrev] = useState(false);
  const [canNext, setCanNext] = useState(false);

  const update = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    setCanPrev(el.scrollLeft > 4);
    setCanNext(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    update();
    el.addEventListener('scroll', update, { passive: true });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    ro?.observe(el);
    return () => {
      el.removeEventListener('scroll', update);
      ro?.disconnect();
    };
  }, [update]);

  const scroll = (dir: 1 | -1) => {
    const el = ref.current;
    if (!el) return;
    el.scrollBy({ left: dir * el.clientWidth * 0.85, behavior: 'smooth' });
  };

  const headingId = testId ? `${testId}-title` : undefined;
  return (
    <section data-testid={testId} aria-labelledby={headingId} className={cn('group/row relative', className)}>
      <div className={cn(inset === 'gutter' ? 'page-gutter' : 'page-x', 'mb-2.5 flex items-baseline justify-between gap-4')}>
        <h2 id={headingId} className="text-lg font-semibold lg:text-xl">
          {title}
        </h2>
        {action}
      </div>
      <div className="relative">
        <div
          ref={ref}
          className={cn(
            'no-scrollbar flex snap-x snap-mandatory gap-3 overflow-x-auto overscroll-x-contain pb-2 lg:gap-4',
            '[scroll-padding-inline:max(1rem,var(--safe-left))] sm:[scroll-padding-inline:1.5rem]',
            // Snapping lines cards up at the scroll padding, so it matches the row's own padding:
            // otherwise a row long enough to scroll snaps to the screen edge on a wide screen while
            // a short one stays under its heading.
            inset === 'gutter' ? 'page-gutter lg:[scroll-padding-inline:2.5rem]' : 'page-x lg:[scroll-padding-inline:max(2.5rem,calc((100%-var(--content-max))/2))]',
          )}
          role="list"
        >
          {children}
        </div>
        <RowArrow side="left" visible={canPrev} onClick={() => scroll(-1)} layout={layout} />
        <RowArrow side="right" visible={canNext} onClick={() => scroll(1)} layout={layout} />
      </div>
    </section>
  );
}

export function RowItem({ children, layout = 'poster', className }: { children: ReactNode; layout?: 'poster' | 'landscape'; className?: string }) {
  return (
    <div role="listitem" className={cn('shrink-0 snap-start', ROW_ITEM[layout], className)}>
      {children}
    </div>
  );
}

function RowArrow({ side, visible, onClick, layout }: { side: 'left' | 'right'; visible: boolean; onClick: () => void; layout: 'poster' | 'landscape' }) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-hidden="true"
      onClick={onClick}
      className={cn(
        'absolute top-0 z-10 hidden w-10 items-center justify-center text-fg-0 transition-opacity duration-[var(--dur-fast)] lg:flex',
        layout === 'poster' ? 'bottom-12' : 'bottom-11',
        side === 'left' ? 'left-0 bg-gradient-to-r from-bg-0/90 to-transparent' : 'right-0 bg-gradient-to-l from-bg-0/90 to-transparent',
        visible ? 'opacity-0 group-hover/row:opacity-100' : 'pointer-events-none opacity-0',
      )}
    >
      <span className="glass grid size-10 place-items-center rounded-pill border border-line-2">
        {side === 'left' ? <ChevronLeft className="size-5" /> : <ChevronRight className="size-5" />}
      </span>
    </button>
  );
}
