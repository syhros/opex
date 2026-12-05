import { describe, expect, it } from 'vitest';
import { markContinued, showSkipIntro, wasContinued } from './intro';

describe('showSkipIntro', () => {
  const intro = { start: 62, end: 121 };
  it('shows during the intro only', () => {
    expect(showSkipIntro(intro, 61.9)).toBe(false);
    expect(showSkipIntro(intro, 62)).toBe(true);
    expect(showSkipIntro(intro, 119.5)).toBe(true);
    expect(showSkipIntro(intro, 120.2)).toBe(false);
  });
  it('hides without an intro', () => {
    expect(showSkipIntro(null, 70)).toBe(false);
    expect(showSkipIntro({ start: 10, end: 12 }, 11)).toBe(false);
  });
});

describe('playing on', () => {
  it('remembers only the episode the player moved on to, until it is left', () => {
    expect(wasContinued(5)).toBe(false);
    markContinued(5);
    expect(wasContinued(5)).toBe(true);
    expect(wasContinued(6)).toBe(false);
    markContinued(null);
    expect(wasContinued(5)).toBe(false);
  });
});
