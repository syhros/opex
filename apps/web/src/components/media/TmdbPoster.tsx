/** Small poster straight from TMDB's image CDN (titles that aren't in a library have no local artwork). */
export function TmdbPoster({ url, title }: { url: string | null; title: string }) {
  return (
    <div className="aspect-[2/3] w-12 shrink-0 overflow-hidden rounded-sm bg-bg-3">
      {url ? (
        <img src={url} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" className="size-full object-cover" />
      ) : (
        <span className="grid size-full place-items-center text-xs font-semibold text-fg-2">{title.slice(0, 1)}</span>
      )}
    </div>
  );
}
