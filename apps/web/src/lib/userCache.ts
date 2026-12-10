/** The Workbox runtime cache that holds /api responses (vite.config.ts → runtimeCaching). */
export const API_CACHE = 'opex-api';
/** …and the one that holds /img responses (posters can show titles another account may not see). */
export const IMG_CACHE = 'opex-img';

/**
 * Forget cached API responses on this device. They are keyed by URL, not by account, so after
 * signing out (or in as someone else) a slow request could otherwise fall back to the previous
 * account's Home, history, playlists and posters.
 */
export async function clearUserApiCache(): Promise<void> {
  try {
    if (typeof caches !== 'undefined') await Promise.all([caches.delete(API_CACHE), caches.delete(IMG_CACHE)]);
  } catch {
    // Cache Storage unavailable (private mode, insecure context): nothing was cached.
  }
}
