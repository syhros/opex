/** The Workbox runtime cache that holds /api responses (vite.config.ts → runtimeCaching). */
export const API_CACHE = 'opex-api';

/**
 * Forget cached API responses on this device. They are keyed by URL, not by account, so after
 * signing out (or in as someone else) a slow request could otherwise fall back to the previous
 * account's Home, history and playlists.
 */
export async function clearUserApiCache(): Promise<void> {
  try {
    if (typeof caches !== 'undefined') await caches.delete(API_CACHE);
  } catch {
    // Cache Storage unavailable (private mode, insecure context): nothing was cached.
  }
}
