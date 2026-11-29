/**
 * The in-app mini player: the player shrinks into a small window in a corner and keeps
 * playing while the rest of opex is browsed. One player is mounted by `PlayerHost` (in the
 * signed-in layout) for both the full /watch page and the mini window, so switching between
 * them never reloads the video.
 */
import { useRouterState } from '@tanstack/react-router';
import { createStore } from '@/lib/store';
import type { WatchSearch } from '@/router';

export interface MiniPlayerState {
  itemId: number;
  search: WatchSearch;
  /** Desktop app: the picture is in the pop-out window, so the mini player itself is hidden. */
  popped?: boolean;
}

/** Set while the mini player is showing (or the full player was opened from it). */
export const miniPlayerStore = createStore<MiniPlayerState | null>(null);

/** One player per item / playlist position: a new key starts a fresh session. */
export function playerKey(itemId: number, search: WatchSearch): string {
  return `${itemId}-${search.playlist ?? ''}-${search.index ?? ''}`;
}

/** This server's /watch/<id> page (not a friend's /s/<server>/watch/<id>), or null. */
export function useLocalWatch(): MiniPlayerState | null {
  return useRouterState({
    select: (s) => {
      const m = s.matches.find((x) => x.routeId.endsWith('/watch/$itemId') && !x.routeId.includes('$serverId'));
      if (!m) return null;
      const itemId = Number((m.params as { itemId?: string }).itemId);
      return Number.isFinite(itemId) ? { itemId, search: m.search as WatchSearch } : null;
    },
  });
}

// ── size ──
const WIDTH_KEY = 'opex.miniPlayer.width';
const MIN_WIDTH = 200;

export function clampMiniWidth(w: number, viewport = typeof window === 'undefined' ? 1280 : window.innerWidth): number {
  const max = Math.max(MIN_WIDTH, Math.min(1280, viewport - 24));
  return Math.round(Math.min(max, Math.max(MIN_WIDTH, w)));
}

export function readMiniWidth(): number {
  const viewport = typeof window === 'undefined' ? 1280 : window.innerWidth;
  let stored = NaN;
  try {
    stored = Number(localStorage.getItem(WIDTH_KEY));
  } catch {
    /* storage blocked */
  }
  return clampMiniWidth(stored > 0 ? stored : viewport < 640 ? viewport * 0.6 : 400, viewport);
}

export function storeMiniWidth(w: number): void {
  try {
    localStorage.setItem(WIDTH_KEY, String(Math.round(w)));
  } catch {
    /* storage blocked */
  }
}

// ── position ──
const POS_KEY = 'opex.miniPlayer.pos';
const EDGE = 8;

/** Top-left corner of a mini player that's been dragged (viewport px). */
export interface MiniPos {
  x: number;
  y: number;
}

/** Keep a w×h window inside the viewport, EDGE px from its sides. */
export function clampMiniPos(pos: MiniPos, w: number, h: number, vw = window.innerWidth, vh = window.innerHeight): MiniPos {
  return {
    x: Math.round(Math.min(Math.max(EDGE, pos.x), Math.max(EDGE, vw - w - EDGE))),
    y: Math.round(Math.min(Math.max(EDGE, pos.y), Math.max(EDGE, vh - h - EDGE))),
  };
}

/** Where the mini player was left, or null: its default corner (bottom right). */
export function readMiniPos(): MiniPos | null {
  try {
    const v = JSON.parse(localStorage.getItem(POS_KEY) ?? 'null') as unknown;
    if (v && typeof v === 'object' && Number.isFinite((v as MiniPos).x) && Number.isFinite((v as MiniPos).y)) return { x: (v as MiniPos).x, y: (v as MiniPos).y };
  } catch {
    /* storage blocked or bad value */
  }
  return null;
}

export function storeMiniPos(pos: MiniPos | null): void {
  try {
    if (pos) localStorage.setItem(POS_KEY, JSON.stringify({ x: Math.round(pos.x), y: Math.round(pos.y) }));
    else localStorage.removeItem(POS_KEY);
  } catch {
    /* storage blocked */
  }
}
