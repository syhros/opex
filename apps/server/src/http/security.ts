import crypto from 'node:crypto';

/** CSP hash sources ('sha256-…') for every inline <script> (no src) in an HTML document. */
export function inlineScriptHashes(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
    out.push(`'sha256-${crypto.createHash('sha256').update(m[1]!, 'utf8').digest('base64')}'`);
  }
  return out;
}

/**
 * The page's Content-Security-Policy. Scripts: the app's own files, its inline pre-paint script
 * (by hash), the inlined Home data (by per-response nonce) and WebAssembly for the styled
 * subtitle renderer. blob: covers hls.js (MSE media, its worker) and data: the blurhash previews.
 * Inline styles stay allowed: Radix's scroll lock and the launch splash use them.
 * imageOrigins: other origins images may come from: TMDB's image server, for the posters of titles
 * that aren't in a library (search, watchlist, playlists, fix match), which have no local artwork.
 */
export function contentSecurityPolicy(opts: { scriptHashes: readonly string[]; nonce?: string; imageOrigins?: readonly string[] }): string {
  const script = ["'self'", "'wasm-unsafe-eval'", ...opts.scriptHashes, ...(opts.nonce ? [`'nonce-${opts.nonce}'`] : [])];
  return [
    "default-src 'self'",
    `script-src ${script.join(' ')}`,
    "style-src 'self' 'unsafe-inline'",
    ["img-src 'self' data: blob:", ...(opts.imageOrigins ?? [])].join(' '),
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
    "connect-src 'self'",
    "font-src 'self' data: blob:",
    "manifest-src 'self'",
    // Film trailers: YouTube's own embedded player (youtube-nocookie), opened by Watch trailer.
    'frame-src https://www.youtube-nocookie.com',
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join('; ');
}

/** The origin of an http(s) URL (for imageOrigins), or null. */
export function originOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : null;
  } catch {
    return null;
  }
}

/** Sent with every response. */
export const BASE_SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  // Links out (IMDb, TMDB, indexers) get the origin at most, never the page path.
  'Referrer-Policy': 'same-origin',
};

export function newNonce(): string {
  return crypto.randomBytes(16).toString('base64');
}
