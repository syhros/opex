import { describe, expect, it } from 'vitest';
import { hlsStartS } from '../src/playback/manager';

describe('hlsStartS', () => {
  const starts = [0, 10.4, 20.8, 126.585, 137.012, 142.059];
  it('starts HLS at the beginning of the segment holding the start point', () => {
    expect(hlsStartS(starts, 140)).toBe(137.012);
    expect(hlsStartS(starts, 15)).toBe(10.4);
  });
  it('treats a start on (or a hair before) a boundary as that segment, never the previous one', () => {
    // The Good Doctor resume point: exactly on the boundary between segments 3 and 4.
    expect(hlsStartS(starts, 137.012)).toBe(137.012);
    expect(hlsStartS(starts, 137.0115)).toBe(137.012);
  });
  it('starts at 0 without a start point', () => {
    expect(hlsStartS(starts, 0)).toBe(0);
    expect(hlsStartS([], 50)).toBe(0);
  });
});
