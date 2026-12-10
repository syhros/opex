/**
 * A link to somewhere outside opex, or undefined when it isn't plain http(s). These URLs come
 * from indexers, metadata services and release feeds; a `javascript:` or `data:` one would run
 * as opex, signed in as whoever clicks it.
 */
export function safeHref(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : undefined;
  } catch {
    return undefined;
  }
}
