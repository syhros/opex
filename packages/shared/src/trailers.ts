/** A film's trailer: a YouTube video, played in YouTube's own embedded player inside opex. */
export interface Trailer {
  /** YouTube video id; null when the film has none. */
  key: string | null;
  name: string | null;
}

export interface TmdbVideo {
  key: string;
  site: string;
  type: string;
  name?: string;
  official?: boolean;
  iso_639_1?: string | null;
  size?: number;
  published_at?: string;
}

/**
 * The best trailer from TMDB's videos: YouTube only; a Trailer before a Teaser before anything
 * else; your language, then English, then any; official before fan uploads; bigger, then newer.
 */
export function pickTrailer(videos: readonly TmdbVideo[] | null | undefined, language = 'en'): Trailer {
  const lang = language.split('-')[0]!.toLowerCase();
  const typeRank = (t: string) => (t === 'Trailer' ? 0 : t === 'Teaser' ? 1 : 2);
  const langRank = (l: string | null | undefined) => (l === lang ? 0 : l === 'en' ? 1 : 2);
  const usable = (videos ?? []).filter((v) => v.site === 'YouTube' && /^[\w-]{6,20}$/.test(v.key) && (v.type === 'Trailer' || v.type === 'Teaser'));
  const best = usable.slice().sort(
    (a, b) =>
      typeRank(a.type) - typeRank(b.type) ||
      langRank(a.iso_639_1) - langRank(b.iso_639_1) ||
      Number(b.official ?? false) - Number(a.official ?? false) ||
      (b.size ?? 0) - (a.size ?? 0) ||
      (b.published_at ?? '').localeCompare(a.published_at ?? ''),
  )[0];
  return best ? { key: best.key, name: best.name ?? null } : { key: null, name: null };
}

/** The embed address: youtube-nocookie (no tracking cookies until it plays), autoplaying. */
export function trailerEmbedUrl(key: string, origin?: string): string {
  const q = new URLSearchParams({ autoplay: '1', rel: '0', playsinline: '1', modestbranding: '1' });
  if (origin) q.set('origin', origin);
  return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(key)}?${q.toString()}`;
}
