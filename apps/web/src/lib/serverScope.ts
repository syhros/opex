/**
 * Which server's library the page shows: null for this server, or a linked friend's server id
 * when the URL is /s/<id>/…. The friend's content is fetched through this server's proxy
 * (/api/remote/<id>/…); everything personal to this server (the account, prefs, watchlist,
 * playlists, admin) stays local.
 */
const SCOPE_RE = /^\/s\/(\d+)(?:\/|$)/;

export function scopeFromPath(pathname: string): number | null {
  const m = SCOPE_RE.exec(pathname);
  return m ? Number(m[1]) : null;
}

export function currentScope(): number | null {
  return typeof window === 'undefined' ? null : scopeFromPath(window.location.pathname);
}

/** API paths that describe a server's library and so go to the friend's server in scope. */
const CONTENT_RE =
  /^\/api\/(home|libraries(\/\d+(\/items)?)?|items\/\d+(\/(similar|seasons|episodes|next|watched))?|people\/\d+|search|continue(\/\d+)?|progress|playback\/.+)$/;

export function scopedApiPath(path: string, scope: number | null): string {
  if (scope === null) return path;
  const q = path.indexOf('?');
  const bare = q < 0 ? path : path.slice(0, q);
  if (!CONTENT_RE.test(bare)) return path;
  return `/api/remote/${scope}${path.slice(4)}`;
}

/** Artwork: a friend's images come through the proxy too. */
export function scopedImagePath(path: string, scope: number | null): string {
  return scope === null || !path.startsWith('/img/') ? path : `/api/remote/${scope}${path}`;
}
