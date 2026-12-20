import { describe, expect, it } from 'vitest';
import { neighbours } from '../src/library/intro';

const season = (n: number, copies = 1, s = 1, from = 0) =>
  Array.from({ length: n * copies }, (_, k) => ({ episode: from + Math.floor(k / copies), season: s }));

describe('episodes to compare with', () => {
  it('takes two either side in the season', () => {
    const eps = season(6);
    expect(neighbours(eps, 2)).toEqual([3, 1, 4, 0]);
    expect(neighbours(eps, 0)).toEqual([1, 2]);
  });

  it('never compares an episode with another copy of itself', () => {
    // Tulsa King: a Blu-ray and a WEB-DL of each episode, next to each other.
    const eps = season(9, 2);
    const near = neighbours(eps, 4); // E3, first copy
    expect(near.map((k) => eps[k]!.episode)).toEqual([3, 1, 4, 0]);
    // The second copy gets the same episodes.
    expect(neighbours(eps, 5).map((k) => eps[k]!.episode)).toEqual([3, 1, 4, 0]);
  });

  it('borrows from the next season when a season is too short', () => {
    const eps = [...season(1, 1, 1, 0), ...season(3, 1, 2, 1)];
    expect(neighbours(eps, 0).map((k) => eps[k]!.episode)).toEqual([1, 2]);
    // A single episode in two copies, with nothing else in the show: nobody to compare with.
    expect(neighbours(season(1, 2), 0)).toEqual([]);
  });
});
