import { describe, expect, it } from 'vitest';
import { blackLines, findBars, findCredits, isCreditsTile, statsOf, type TileStats } from '../src/library/credits';

// Picture, credits and black thumbnails with the statistics seen on real films.
const PIC = { black: 0.02, edges: 0.02, colorful: 0.2 };
const DIM = { black: 0.42, edges: 0.03, colorful: 0 }; // a dim, colourless scene
const DENSE = { black: 0.5, edges: 0.14, colorful: 0 }; // packed credit pages
const SPARSE = { black: 0.88, edges: 0.024, colorful: 0 }; // thin columns of names
const BLACK = { black: 1, edges: 0, colorful: 0 };

/** Tiles every 10 s from `startT`, from a pattern string: . picture, d dim, C dense, c sparse, _ black. */
function tiles(startT: number, pattern: string): TileStats[] {
  const kinds: Record<string, Omit<TileStats, 't'>> = { '.': PIC, d: DIM, C: DENSE, c: SPARSE, _: BLACK };
  return [...pattern].map((ch, i) => ({ t: startT + i * 10, ...kinds[ch]! }));
}

describe('isCreditsTile', () => {
  it('tells credits (dense or sparse) and black from picture, including dim scenes', () => {
    expect(isCreditsTile(DENSE)).toBe(true);
    expect(isCreditsTile(SPARSE)).toBe(true);
    expect(isCreditsTile(BLACK)).toBe(true);
    expect(isCreditsTile(PIC)).toBe(false);
    expect(isCreditsTile(DIM)).toBe(false);
    expect(isCreditsTile({ ...DENSE, colorful: 0.1 })).toBe(false);
  });
});

describe('findCredits', () => {
  it('finds the rolling credits and the scene after them (one post-credits scene)', () => {
    // Film (with a dim scene), coloured titles, a dim mid-credits scene, black from 7430,
    // credits from 7470, a 40 s scene at 7820, black to the end (7880).
    const t = tiles(6900, '.'.repeat(34) + 'dddd' + '.'.repeat(10) + 'ddddd' + '____' + 'C'.repeat(35) + '....' + '__');
    const m = findCredits(t, 7880, 10)!;
    expect(m.source).toBe('video');
    expect(m.start).toBe(7425);
    expect(m.scenes).toHaveLength(1);
    // The scene is offered from just after the last credits frame, to its end.
    expect(m.scenes[0]!.start).toBeGreaterThan(7810);
    expect(m.scenes[0]!.start).toBeLessThanOrEqual(7820);
    expect(m.scenes[0]!.end).toBe(7860);
  });

  it('finds two scenes in the credits and ignores one-thumbnail blips', () => {
    const t = tiles(6000, '.'.repeat(20) + 'c'.repeat(15) + '.' + 'c'.repeat(10) + '......' + 'C'.repeat(12) + '.....' + '_');
    const m = findCredits(t, 6700, 10)!;
    expect(m.start).toBeCloseTo(6195, 0);
    expect(m.scenes.map((s) => Math.round(s.end))).toEqual([6520, 6690]);
  });

  it('returns null when the end of the film is not credits', () => {
    expect(findCredits(tiles(6000, '.'.repeat(60)), 6600, 10)).toBeNull();
    // A long dark stretch early in the tail followed by more film isn't credits either.
    expect(findCredits(tiles(5000, 'C'.repeat(8) + '.'.repeat(60)), 5700, 10)).toBeNull();
  });
});

describe('statsOf', () => {
  it('measures black, text edges and colour in the centre of a frame', () => {
    const w = 40;
    const h = 20;
    const black = Buffer.alloc(w * h * 3);
    expect(statsOf(black, w, h, 3)).toEqual({ black: 1, edges: 0, colorful: 0 });
    // White vertical stripes every 4 px on black: text-like edges, no colour.
    const text = Buffer.alloc(w * h * 3);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x += 4) text.fill(255, (y * w + x) * 3, (y * w + x + 2) * 3);
    const s = statsOf(text, w, h, 3);
    expect(s.edges).toBeGreaterThan(0.3);
    expect(s.colorful).toBe(0);
    const red = Buffer.alloc(w * h * 3);
    for (let i = 0; i < w * h; i++) red[i * 3] = 220;
    expect(statsOf(red, w, h, 3).colorful).toBe(1);
  });
});

describe('findBars', () => {
  // A 32×18 thumbnail: picture rows lit, `bar` rows black at top and bottom.
  const thumb = (bar: number, lum = 120) => {
    const w = 32;
    const h = 18;
    const raw = Buffer.alloc(w * h * 3);
    for (let y = bar; y < h - bar; y++) raw.fill(lum, y * w * 3, (y + 1) * w * 3);
    return blackLines(raw, w, h, 3);
  };
  it('finds letterbox bars that are black in nearly every sample', () => {
    const area = findBars(Array.from({ length: 20 }, () => thumb(2)));
    expect(area.top).toBeCloseTo(2 / 18, 3);
    expect(area.bottom).toBeCloseTo(2 / 18, 3);
    expect(area.left).toBe(0);
  });
  it('is outvoted by dark shots and ignores fades, edge noise and too few samples', () => {
    const dark = [...Array.from({ length: 18 }, () => thumb(0)), thumb(5), thumb(5)];
    expect(findBars(dark)).toEqual({ top: 0, bottom: 0, left: 0, right: 0 });
    const withFades = [...Array.from({ length: 10 }, () => thumb(2)), ...Array.from({ length: 6 }, () => thumb(0, 0))];
    expect(findBars(withFades).top).toBeCloseTo(2 / 18, 3);
    expect(findBars(Array.from({ length: 3 }, () => thumb(2)))).toEqual({ top: 0, bottom: 0, left: 0, right: 0 });
  });
});
