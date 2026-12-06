import { useEffect, useRef, type RefObject } from 'react';
import { PINCH_STEP, WHEEL_STEP } from './gridZoom';

/** -1: zoom in (bigger posters), +1: zoom out. x and y: the viewport point to keep still. */
export type ZoomStep = (dir: -1 | 1, x: number, y: number) => void;

interface SafariGestureEvent extends UIEvent {
  scale: number;
  clientX: number;
  clientY: number;
}

/**
 * Zoom gestures over `ref`: a pinch (two fingers on a touch screen, or a trackpad, which browsers
 * send as Ctrl + wheel and Safari as gesture events), Ctrl/⌘ + wheel, and Ctrl/⌘ + plus or minus.
 * A plain wheel still scrolls. Each step calls `onStep` once; a gesture keeps stepping as it goes on.
 */
export function useGridZoom(ref: RefObject<HTMLElement | null>, onStep: ZoomStep, enabled = true) {
  const step = useRef(onStep);
  step.current = onStep;

  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;

    // Ctrl + wheel. Trackpad pinches arrive as many small deltas, mouse wheels as a few big ones.
    let wheel = 0;
    let wheelIdle: ReturnType<typeof setTimeout> | undefined;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault(); // not the browser's page zoom
      wheel += e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
      clearTimeout(wheelIdle);
      wheelIdle = setTimeout(() => (wheel = 0), 250);
      if (Math.abs(wheel) >= WHEEL_STEP) {
        step.current(wheel < 0 ? -1 : 1, e.clientX, e.clientY);
        wheel = 0;
      }
    };

    // Safari (Mac trackpads, iPhone and iPad): gesture events carry the pinch's scale.
    let gestureBase = 1;
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      gestureBase = (e as SafariGestureEvent).scale || 1;
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      const g = e as SafariGestureEvent;
      const ratio = g.scale / gestureBase;
      if (ratio >= PINCH_STEP || ratio <= 1 / PINCH_STEP) {
        step.current(ratio > 1 ? -1 : 1, g.clientX, g.clientY);
        gestureBase = g.scale;
      }
    };
    const safari = 'ongesturestart' in window;

    // Other touch screens: two fingers spreading or closing.
    let touchBase = 0;
    const spread = (t: TouchList) => Math.hypot(t[0]!.clientX - t[1]!.clientX, t[0]!.clientY - t[1]!.clientY);
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) touchBase = spread(e.touches);
    };
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 2 || !touchBase) return;
      e.preventDefault(); // not the page's pinch zoom
      const d = spread(e.touches);
      const ratio = d / touchBase;
      if (ratio >= PINCH_STEP || ratio <= 1 / PINCH_STEP) {
        const [a, b] = [e.touches[0]!, e.touches[1]!];
        step.current(ratio > 1 ? -1 : 1, (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
        touchBase = d;
      }
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) touchBase = 0;
    };

    // Ctrl/⌘ + plus or minus, keeping the top row on screen where it is.
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const dir = e.key === '=' || e.key === '+' ? -1 : e.key === '-' || e.key === '_' ? 1 : 0;
      if (!dir) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      step.current(dir, r.left + r.width / 2, topOfView(r));
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    if (safari) {
      el.addEventListener('gesturestart', onGestureStart);
      el.addEventListener('gesturechange', onGestureChange);
    } else {
      el.addEventListener('touchstart', onTouchStart, { passive: true });
      el.addEventListener('touchmove', onTouchMove, { passive: false });
      el.addEventListener('touchend', onTouchEnd, { passive: true });
      el.addEventListener('touchcancel', onTouchEnd, { passive: true });
    }
    window.addEventListener('keydown', onKey);
    return () => {
      clearTimeout(wheelIdle);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('gesturestart', onGestureStart);
      el.removeEventListener('gesturechange', onGestureChange);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
      window.removeEventListener('keydown', onKey);
    };
  }, [ref, enabled]);
}

/**
 * The viewport y of the first row in view: the grid's top while it's on screen, else just under
 * the top bar. Zooming about it (buttons, keys) leaves what you were looking at at the top.
 */
export function topOfView(grid: DOMRect): number {
  return Math.max(grid.top + 1, 80);
}
