import { describe, expect, it } from 'vitest';
import { ratingAge, ratingAllowed } from './ratings';

describe('age ratings', () => {
  it('reads ratings from different countries as an age', () => {
    expect(ratingAge('PG-13')).toBe(13);
    expect(ratingAge('R')).toBe(17);
    expect(ratingAge('TV-MA')).toBe(17);
    expect(ratingAge('TV-Y7')).toBe(7);
    expect(ratingAge('U')).toBe(0);
    expect(ratingAge('12A')).toBe(12);
    expect(ratingAge('15')).toBe(15);
    expect(ratingAge('FSK 16')).toBe(16);
    expect(ratingAge('MA15+')).toBe(15);
    expect(ratingAge('NR')).toBeNull();
    expect(ratingAge(null)).toBeNull();
  });

  it('applies a limit, with unrated titles shown unless hidden', () => {
    expect(ratingAllowed('R', null, true)).toBe(true);
    expect(ratingAllowed('PG', 12, false)).toBe(true);
    expect(ratingAllowed('15', 12, false)).toBe(false);
    expect(ratingAllowed(null, 12, false)).toBe(true);
    expect(ratingAllowed(null, 12, true)).toBe(false);
  });
});
