/**
 * The mini player in the desktop app. mpv draws the picture in a window behind this one and
 * the page is see-through while it plays, so to show the picture in a small box the page
 * paints its own background with a rounded hole where the mini player sits (app.css,
 * html.opex-native-mini), and mpv's window is moved to fill that hole (setVideoRect).
 *
 * The hole is cut from the page content, which scrolls. Chromium scrolls on its own thread,
 * ahead of this code, so a normal scroll carried the hole off the picture for a frame or two
 * (the desktop showed through, the picture was cut off). While the mini player is up, a mouse
 * wheel over the page scrolls from here instead, and the hole moves in the same frame.
 *
 * Dragging moves mpv's window, which lands a few frames after the page has moved the box.
 * So the hole and the box follow mpv's window, not the pointer: each new place is sent first,
 * and the box (shifted back with a CSS translate) and the hole catch up when the app says
 * mpv's window is there. The picture never trails its box.
 */
import { useEffect } from 'react';
import type { NativeVideoRect, OpexNativeBridge } from '@opex/shared';

const VARS = ['--mini-x', '--mini-y', '--mini-w', '--mini-h', '--mini-hole'] as const;
/** The mini player's corner radius (rounded-xl). */
const RADIUS = 12;
/** Share of the wheel scroll still to go that each frame covers (an ease-out glide). */
const GLIDE = 0.3;

/** Whether something between `target` and the page can scroll by `dy` itself (a panel, a list). */
function scrollsInside(target: EventTarget | null, dy: number): boolean {
  for (let n = target instanceof Element ? target : null; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
    if (n.scrollHeight <= n.clientHeight + 1) continue;
    if (!/(auto|scroll|overlay)/.test(getComputedStyle(n).overflowY)) continue;
    if (dy < 0 ? n.scrollTop > 0 : n.scrollTop + n.clientHeight < n.scrollHeight - 1) return true;
  }
  return false;
}

/** A w×h rounded rectangle, drawn at its real size so the corners don't stretch. */
function holeImage(w: number, h: number): string {
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${w}' height='${h}'><rect width='${w}' height='${h}' rx='${RADIUS}'/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

export function useNativeMiniHole(el: HTMLElement | null, bridge: OpexNativeBridge | null, active: boolean): void {
  useEffect(() => {
    if (!active || !el || !bridge?.setVideoRect) return;
    const root = document.documentElement;
    const content = document.querySelector<HTMLElement>('[data-app-content]');
    let alive = true;
    let frame = 0;
    let last = '';
    let holeSize = '';
    /** Where mpv's window is (the last place the app confirmed); null until the first. */
    let shown: NativeVideoRect | null = null;
    let sent = 0;
    let confirmed = 0;
    /** The translate holding the box over mpv's window while it catches up. */
    let tx = 0;
    let ty = 0;

    /** Put the box and the hole over mpv's window. `r` is where the box's layout puts it. */
    const place = (r: NativeVideoRect) => {
      const s = shown ?? r;
      const nx = Math.round((s.x - r.x) * 100) / 100;
      const ny = Math.round((s.y - r.y) * 100) / 100;
      if (nx !== tx || ny !== ty) {
        tx = nx;
        ty = ny;
        el.style.translate = tx || ty ? `${tx}px ${ty}px` : '';
      }
      // The hole is cut from the page content, which scrolls: place it in the content's own
      // coordinates.
      const c = content?.getBoundingClientRect() ?? { left: 0, top: 0 };
      root.style.setProperty('--mini-x', `${s.x - c.left}px`);
      root.style.setProperty('--mini-y', `${s.y - c.top}px`);
      root.style.setProperty('--mini-w', `${s.width}px`);
      root.style.setProperty('--mini-h', `${s.height}px`);
      const size = `${Math.round(s.width)}x${Math.round(s.height)}`;
      if (size !== holeSize) {
        holeSize = size;
        root.style.setProperty('--mini-hole', holeImage(Math.round(s.width), Math.round(s.height)));
      }
    };
    /** Where the box's layout puts it, without the catch-up translate. */
    const layoutRect = (): NativeVideoRect => {
      const b = el.getBoundingClientRect();
      return { x: b.left - tx, y: b.top - ty, width: b.width, height: b.height };
    };
    const update = () => {
      frame = 0;
      const r = layoutRect();
      const key = [r.x, r.y, r.width, r.height].map(Math.round).join(',');
      if (key !== last) {
        last = key;
        const id = ++sent;
        const done = () => {
          // Replies come back in order; a stale one never moves the box backwards.
          if (!alive || id <= confirmed) return;
          confirmed = id;
          shown = r;
          place(layoutRect());
        };
        const reply = bridge.setVideoRect!(r);
        if (reply && typeof reply.then === 'function') void reply.then(done, done);
        else done();
      }
      place(r);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    // Moved, resized or scrolled: catch up before this frame is drawn, not in the next one.
    const now = () => {
      if (frame) cancelAnimationFrame(frame);
      update();
    };

    // The wheel: scroll the page here, a little each frame, moving the hole with it.
    let pending = 0;
    let glide = 0;
    const step = () => {
      glide = 0;
      const max = document.documentElement.scrollHeight - window.innerHeight;
      pending = Math.max(-window.scrollY, Math.min(max - window.scrollY, pending));
      const d = Math.abs(pending) <= 2 ? Math.round(pending) : Math.round(pending * GLIDE) || Math.sign(pending);
      if (d) {
        window.scrollBy({ top: d, behavior: 'instant' });
        pending -= d;
        update();
      } else pending = 0;
      if (pending) glide = requestAnimationFrame(step);
    };
    const onWheel = (e: WheelEvent) => {
      if (e.defaultPrevented || e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      if (scrollsInside(e.target, e.deltaY)) return;
      e.preventDefault();
      const unit = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 40 : e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? window.innerHeight : 1;
      pending += e.deltaY * unit;
      if (!glide) glide = requestAnimationFrame(step);
    };

    update();
    root.classList.add('opex-native-mini');
    const ro = new ResizeObserver(now);
    ro.observe(el);
    const mo = new MutationObserver(now); // dragged: its left / top change
    mo.observe(el, { attributes: true, attributeFilter: ['style', 'class'] });
    window.addEventListener('scroll', now, { passive: true });
    window.addEventListener('resize', schedule);
    window.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(glide);
      ro.disconnect();
      mo.disconnect();
      window.removeEventListener('scroll', now);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('wheel', onWheel);
      alive = false;
      el.style.translate = '';
      root.classList.remove('opex-native-mini');
      for (const v of VARS) root.style.removeProperty(v);
      void bridge.setVideoRect!(null);
    };
  }, [el, bridge, active]);
}
