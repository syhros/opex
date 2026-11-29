import { describe, expect, it } from 'vitest';
import { creditsSkip, upNextStart } from './credits';

const two = { start: 7000, scenes: [{ start: 7300, end: 7380 }, { start: 7700, end: 7760 }] };

describe('creditsSkip', () => {
  it('offers the next scene during the credits, numbered when there are several', () => {
    expect(creditsSkip(two, 6900, 7800)).toBeNull(); // before the credits
    expect(creditsSkip(two, 7010, 7800)).toEqual({ to: 7300, label: 'Skip to after-credits scene 1 of 2' });
    expect(creditsSkip(two, 7320, 7800)).toBeNull(); // the scene is playing
    expect(creditsSkip(two, 7400, 7800)).toEqual({ to: 7700, label: 'Skip to after-credits scene 2 of 2' });
    expect(creditsSkip(two, 7770, 7800)).toEqual({ to: null, label: 'Skip credits' });
    expect(creditsSkip(two, 7798, 7800)).toBeNull(); // the last seconds
  });
  it('says "after-credits scene" for a single one, and handles no credits', () => {
    expect(creditsSkip({ start: 100, scenes: [{ start: 300, end: 340 }] }, 150, 400)?.label).toBe('Skip to after-credits scene');
    expect(creditsSkip({ start: 100, scenes: [] }, 150, 400)).toEqual({ to: null, label: 'Skip credits' });
    expect(creditsSkip(null, 150, 400)).toBeNull();
  });
});

describe('upNextStart', () => {
  it('waits for the last scene in the credits', () => {
    expect(upNextStart(two, 7000, 7800)).toBe(7760);
    expect(upNextStart({ start: 7000, scenes: [] }, 7000, 7800)).toBe(7000);
    expect(upNextStart(null, null, 7800)).toBe(7770);
  });
});
