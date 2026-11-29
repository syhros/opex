import { describe, expect, it } from 'vitest';
import { speedVerdict } from './SpeedTest';

describe('speedVerdict', () => {
  it('says what a measured speed is good for', () => {
    expect(speedVerdict(120)).toMatch(/4K/);
    expect(speedVerdict(30)).toMatch(/1080p and most 4K/);
    expect(speedVerdict(15)).toBe('Good for 1080p');
    expect(speedVerdict(8)).toMatch(/720p/);
    expect(speedVerdict(3)).toMatch(/standard definition/);
    expect(speedVerdict(1)).toMatch(/Too slow/);
  });
});
