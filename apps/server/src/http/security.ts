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
    // data: for hls.js, which gives each subtitle <track> an empty "data:,WEBVTT" source (Safari
    // drops cues from a track without one). Media can't run script.
    "media-src 'self' blob: data:",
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

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * A browser sending a change (POST, PUT, DELETE…) to opex from another site. The session
 * cookie is SameSite=Lax, which stops other sites but not other ports or hosts of the same
 * site (another web app on this machine or its LAN address), and a form can send multipart
 * bodies (a backup restore) without any CORS check. Browsers mark every request with
 * Sec-Fetch-Site (or at least Origin on writes); requests with neither aren't from a web page
 * (native players, a friend's server, scripts) and carry no ambient cookie risk.
 */
export function isCrossSiteWrite(req: { method: string; headers: Record<string, string | string[] | undefined> }): boolean {
  if (SAFE_METHODS.has(req.method.toUpperCase())) return false;
  const site = req.headers['sec-fetch-site'];
  if (typeof site === 'string') return site !== 'same-origin' && site !== 'none';
  const origin = req.headers['origin'];
  if (typeof origin !== 'string') return false;
  if (origin === 'null') return true;
  let originHost: string;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return true;
  }
  const hosts = [req.headers['host'], req.headers['x-forwarded-host']]
    .flatMap((h) => (typeof h === 'string' ? h.split(',') : []))
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return !hosts.includes(originHost);
}

const ABSOLUTE_PATH = /^(?:[A-Za-z]:[\\/]|\\\\|\/)/;

/**
 * What a linked friend's server may see of this one's disks: nothing. File paths (which carry
 * folder layout and often the owner's account name, C:\Users\<name>\…) become the file's name,
 * and library folder lists are emptied. Walks the answer in place; URLs are left alone.
 */
export function hideLocalPaths(value: unknown, depth = 0): void {
  if (depth > 12 || value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const v of value) hideLocalPaths(v, depth + 1);
    return;
  }
  const o = value as Record<string, unknown>;
  for (const [k, v] of Object.entries(o)) {
    if (k === 'path' && typeof v === 'string' && ABSOLUTE_PATH.test(v)) o[k] = v.split(/[\\/]/).pop() ?? '';
    else if (k === 'paths' && Array.isArray(v) && v.every((p) => typeof p === 'string')) o[k] = [];
    else hideLocalPaths(v, depth + 1);
  }
}
