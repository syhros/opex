import { describe, expect, it } from 'vitest';
import { anchoredScroll, autoCols, gridCols, indexAt, maxCols, readZoom, saveZoom, stepCols, type GridGeometry } from './gridZoom';

const GAP = 12;
const geo = (cols: number, width = 1200): GridGeometry => {
  const cardW = (width - GAP * (cols - 1)) / cols;
  return { cols, cardW, rowH: Math.round(cardW * 1.5 + 46 + 20), gapX: GAP, top: 300, left: 40, total: 500 };
};

describe('grid zoom', () => {
  it('starts at the automatic count and steps one column at a time within what fits', () => {
    expect(gridCols(1200, GAP, null)).toBe(autoCols(1200, GAP));
    expect(autoCols(1200, GAP)).toBe(6);
    expect(stepCols(6, -1, 1200, GAP)).toBe(5);
    expect(stepCols(6, 1, 1200, GAP)).toBe(7);
    expect(stepCols(2, -1, 1200, GAP)).toBe(2);
    expect(maxCols(1200, GAP)).toBe(12);
    expect(stepCols(12, 1, 1200, GAP)).toBe(12);
    // A phone holds fewer: posters never get narrower than 56 px.
    expect(maxCols(360, GAP)).toBe(5);
    expect(gridCols(360, GAP, 12)).toBe(5);
    expect(gridCols(360, GAP, null)).toBe(3);
  });

  it('finds the poster under the pointer', () => {
    const g = geo(6);
    // Row 2 (scrolled 0), third column.
    const x = g.left + 2 * (g.cardW + GAP) + 10;
    const y = g.top + 2 * g.rowH + 5;
    expect(indexAt(g, x, y, 0)).toBe(14);
    expect(indexAt(g, x, y - 1000, 1000)).toBe(14);
    expect(indexAt({ ...g, total: 3 }, x, y, 0)).toBe(2);
    expect(indexAt({ ...g, total: 0 }, x, y, 0)).toBe(-1);
  });

  it('keeps that poster under the pointer as the columns change', () => {
    const from = geo(6);
    const to = geo(8);
    const scrollY = 2400;
    const y = 400;
    const index = indexAt(from, 600, y, scrollY);
    const next = anchoredScroll(index, y, scrollY, from, to);
    // The poster's row in the new grid is under y again, at the same share of its height.
    const within = (scrollY + y - (from.top + Math.floor(index / 6) * from.rowH)) / from.rowH;
    const newRowTop = to.top + Math.floor(index / 8) * to.rowH;
    expect(next + y).toBeCloseTo(newRowTop + within * to.rowH, 0);
    expect(anchoredScroll(-1, y, scrollY, from, to)).toBe(scrollY);
  });

  it('remembers each library apart, and forgets on automatic', () => {
    localStorage.clear();
    saveZoom('local:1', 9);
    saveZoom('local:2', 4);
    expect(readZoom('local:1')).toBe(9);
    expect(readZoom('local:2')).toBe(4);
    saveZoom('local:1', null);
    expect(readZoom('local:1')).toBeNull();
    localStorage.setItem('opex.libraryZoom', 'not json');
    expect(readZoom('local:2')).toBeNull();
  });
});
