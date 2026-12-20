import { describe, expect, it } from 'vitest';
import { subtitleTitleExtra } from '../src/playback/manager';

describe('subtitle track names', () => {
  it('keep what a title says beyond the language and SDH', () => {
    // Split (2025): two English SDH tracks that differ only in their titles.
    expect(subtitleTitleExtra('SDH | Positional', 'English')).toBe('Positional');
    expect(subtitleTitleExtra('SDH | Tonemapped', 'English')).toBe('Tonemapped');
    expect(subtitleTitleExtra('English (Commentary)', 'English')).toBe('Commentary');
    expect(subtitleTitleExtra('Jump scare warnings', 'English')).toBe('Jump scare warnings');
    expect(subtitleTitleExtra('English - Songs & Signs', 'English')).toBe('Songs & Signs');
  });

  it('add nothing when the title only repeats the name', () => {
    for (const t of ['SDH', 'English', 'Forced', 'English [Forced]', 'Full', null]) expect(subtitleTitleExtra(t, 'English')).toBeNull();
  });
});
