/**
 * Zooming a library's poster grid, like a photo library: more or fewer posters per row, one
 * column at a time, keeping the poster under the pointer (or between the fingers) where it is.
 * Pure maths here (unit-tested); the gestures are in useGridZoom.
 */

export const MIN_COLS = 2;
export const MAX_COLS = 12;
/** Posters never get narrower than this, however far out you zoom. */
export const MIN_CARD_W = 56;

/** The columns a grid this wide gets when you haven't zoomed: posters about 168, 140 or 100 px wide. */
export function autoCols(width: number, gapX: number): number {
  const minCard = width >= 1024 ? 168 : width >= 600 ? 140 : 100;
  return Math.max(3, Math.floor((width + gapX) / (minCard + gapX)));
}

/** The most columns this width can hold. */
export function maxCols(width: number, gapX: number): number {
  return Math.max(MIN_COLS, Math.min(MAX_COLS, Math.floor((width + gapX) / (MIN_CARD_W + gapX))));
}

/** Columns to draw: your zoom (if any) within what fits, else the automatic count. */
export function gridCols(width: number, gapX: number, chosen: number | null): number {
  if (width <= 0) return 3;
  const auto = Math.min(autoCols(width, gapX), maxCols(width, gapX));
  if (chosen == null) return auto;
  return Math.max(MIN_COLS, Math.min(maxCols(width, gapX), chosen));
}

/** One step in (`dir` -1: bigger posters, fewer columns) or out (+1). Same number back at the end of the range. */
export function stepCols(cols: number, dir: -1 | 1, width: number, gapX: number): number {
  return Math.max(MIN_COLS, Math.min(maxCols(width, gapX), cols + dir));
}

export interface GridGeometry {
  cols: number;
  /** Height of one row, gap included. */
  rowH: number;
  cardW: number;
  gapX: number;
  /** Page offset of the grid's top. */
  top: number;
  /** Viewport x of the grid's left edge. */
  left: number;
  total: number;
}

/** The poster at viewport point (x, y), or the nearest one. -1 for an empty grid. */
export function indexAt(g: GridGeometry, x: number, y: number, scrollY: number): number {
  if (g.total <= 0) return -1;
  const row = Math.max(0, Math.floor((scrollY + y - g.top) / g.rowH));
  const col = Math.max(0, Math.min(g.cols - 1, Math.floor((x - g.left) / (g.cardW + g.gapX))));
  return Math.min(g.total - 1, row * g.cols + col);
}

/**
 * Where to scroll so that poster `index`, which sat under viewport y in the old grid, sits under
 * the same y in the new one (at the same height within its row).
 */
export function anchoredScroll(index: number, y: number, scrollY: number, from: GridGeometry, to: GridGeometry): number {
  if (index < 0) return scrollY;
  const oldTop = from.top + Math.floor(index / from.cols) * from.rowH;
  const within = Math.max(0, Math.min(1, (scrollY + y - oldTop) / from.rowH));
  const newTop = to.top + Math.floor(index / to.cols) * to.rowH;
  return Math.max(0, Math.round(newTop + within * to.rowH - y));
}

/** How far a pinch has to spread (or close) before it takes a step: a quarter wider or narrower. */
export const PINCH_STEP = 1.25;
/** Ctrl + wheel (and trackpad pinches, which browsers send as Ctrl + wheel) per step. */
export const WHEEL_STEP = 60;

const KEY = 'opex.libraryZoom';

/** The columns chosen for a library on this device (null: automatic). */
export function readZoom(library: string): number | null {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, unknown>;
    const v = all[library];
    return typeof v === 'number' && v >= MIN_COLS && v <= MAX_COLS ? v : null;
  } catch {
    return null;
  }
}

export function saveZoom(library: string, cols: number | null): void {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, number>;
    if (cols == null) delete all[library];
    else all[library] = cols;
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // Private mode or storage full: the zoom just isn't remembered.
  }
}
