import { describe, expect, it } from 'vitest';
import { autoQuality } from './quality';

describe('autoQuality', () => {
  it('picks the highest step that fits in 70% of the measured speed', () => {
    expect(autoQuality(50_000_000)).toBe('20');
    expect(autoQuality(15_000_000)).toBe('8');
    expect(autoQuality(1_000_000)).toBe('1');
    expect(autoQuality(null)).toBe('8');
  });

  it('plays the original file when the link easily carries it (the same PC or a home network)', () => {
    // A 60 Mbps 4K remux over a 600 Mbps link.
    expect(autoQuality(600_000_000, 60_000_000)).toBe('original');
    // A 9 Mbps 1080p file over 20 Mbps: 9 × 1.25 fits in 14.
    expect(autoQuality(20_000_000, 9_000_000)).toBe('original');
  });

  it('keeps transcoding when the file is too big for the link', () => {
    // 60 Mbps remux over 50 Mbps (phone on 5G): 20 Mbps step.
    expect(autoQuality(50_000_000, 60_000_000)).toBe('20');
    // Just short of the 25% headroom.
    expect(autoQuality(100_000_000, 60_000_000)).toBe('20');
  });
});
