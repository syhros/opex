import { describe, expect, it } from 'vitest';
import { USAGE_RANGES, usageInterval } from './usage';

describe('usage intervals', () => {
  it('splits every range into 80–100 points, 10 s for 15 minutes and 2 h for 7 days', () => {
    expect(usageInterval(15 * 60)).toBe(10);
    expect(usageInterval(7 * 24 * 3600)).toBe(7200);
    for (const r of USAGE_RANGES) {
      const n = Math.ceil(r.seconds / usageInterval(r.seconds));
      expect(n, r.id).toBeGreaterThanOrEqual(80);
      expect(n, r.id).toBeLessThanOrEqual(100);
    }
  });
});
