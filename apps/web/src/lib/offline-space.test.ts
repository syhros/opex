import { describe, expect, it } from 'vitest';
import { isQuotaError, notEnoughSpace } from './offline';

describe('a full phone', () => {
  it('is told apart from a dropped connection, which is tried again', () => {
    expect(isQuotaError(new DOMException('full', 'QuotaExceededError'))).toBe(true);
    expect(isQuotaError(new TypeError('Failed to fetch'))).toBe(false);
    expect(isQuotaError(new DOMException('gone', 'AbortError'))).toBe(false);
  });

  it('says how much more room is needed, when the browser says how much is free', () => {
    expect(notEnoughSpace(null)).toBe('Not enough space on this device. Free some space, then try again.');
    expect(notEnoughSpace(1.5 * 1024 ** 3)).toMatch(/^Not enough space on this device: 1\.5 GB more is needed\./);
  });
});
