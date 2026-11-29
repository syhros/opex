import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { _blurhashCacheSize, _clearBlurhashCache, blurhashAverageColor, blurhashToDataUrl } from './blurhash';

const HASH = 'LEHV6nWB2yk8pyo0adR*.7kCMdnj';

describe('blurhash helper', () => {
  let getContext: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    _clearBlurhashCache();
    const ctx = {
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
      putImageData: vi.fn(),
    };
    getContext = vi.fn(() => ctx);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(getContext as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(() => 'data:image/png;base64,AAAA');
  });
  afterEach(() => vi.restoreAllMocks());

  it('decodes to a PNG data URL', () => {
    expect(blurhashToDataUrl(HASH)).toBe('data:image/png;base64,AAAA');
    expect(getContext).toHaveBeenCalledTimes(1);
  });

  it('memoises per hash and size', () => {
    blurhashToDataUrl(HASH);
    blurhashToDataUrl(HASH);
    expect(getContext).toHaveBeenCalledTimes(1);
    blurhashToDataUrl(HASH, 16, 16);
    expect(getContext).toHaveBeenCalledTimes(2);
    expect(_blurhashCacheSize()).toBe(2);
  });

  it('returns null for empty or invalid hashes (and caches the miss)', () => {
    expect(blurhashToDataUrl(null)).toBeNull();
    expect(blurhashToDataUrl('')).toBeNull();
    expect(blurhashToDataUrl('not-a-hash')).toBeNull();
    expect(blurhashToDataUrl('not-a-hash')).toBeNull();
    expect(getContext).not.toHaveBeenCalled();
  });

  it('returns null when canvas is unavailable', () => {
    getContext.mockReturnValue(null);
    expect(blurhashToDataUrl(HASH)).toBeNull();
  });

  it('bounds the cache (LRU)', () => {
    // Use valid-length variants by varying size instead of hash.
    for (let i = 1; i <= 610; i++) blurhashToDataUrl(HASH, 4, i);
    expect(_blurhashCacheSize()).toBeLessThanOrEqual(600);
  });

  it('extracts the average colour from the DC component', () => {
    expect(blurhashAverageColor(HASH)).toMatch(/^#[0-9a-f]{6}$/);
    expect(blurhashAverageColor('')).toBeNull();
  });
});
