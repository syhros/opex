/**
 * Blurhash → tiny PNG data URL, memoised (LRU). Used as the placeholder background behind
 * artwork while the real image loads. Decoding a 32×32 hash costs ~0.2ms, and each hash is
 * decoded at most once per session.
 */
import { decode, isBlurhashValid } from 'blurhash';

const MAX_ENTRIES = 600;
const cache = new Map<string, string | null>();

export function blurhashToDataUrl(hash: string | null | undefined, width = 32, height = 32): string | null {
  if (!hash) return null;
  const key = `${hash}|${width}x${height}`;
  if (cache.has(key)) {
    const v = cache.get(key) ?? null;
    // refresh LRU position
    cache.delete(key);
    cache.set(key, v);
    return v;
  }
  const url = decodeToUrl(hash, width, height);
  cache.set(key, url);
  if (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return url;
}

function decodeToUrl(hash: string, width: number, height: number): string | null {
  if (typeof document === 'undefined') return null;
  if (!isBlurhashValid(hash).result) return null;
  try {
    const pixels = decode(hash, width, height);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const img = ctx.createImageData(width, height);
    img.data.set(pixels);
    ctx.putImageData(img, 0, 0);
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

/** Average colour of a blurhash (its DC component) as a CSS hex colour. Cheap; no canvas. */
export function blurhashAverageColor(hash: string | null | undefined): string | null {
  if (!hash || hash.length < 6) return null;
  const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz#$%*+,-.:;=?@[]^_{|}~';
  let value = 0;
  for (const ch of hash.slice(2, 6)) {
    const d = DIGITS.indexOf(ch);
    if (d < 0) return null;
    value = value * 83 + d;
  }
  return `#${value.toString(16).padStart(6, '0').slice(-6)}`;
}

/** Test hook. */
export function _clearBlurhashCache(): void {
  cache.clear();
}
export function _blurhashCacheSize(): number {
  return cache.size;
}
