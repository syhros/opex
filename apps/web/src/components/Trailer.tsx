/**
 * Watch trailer: a film's or show's trailer from TMDB, shown in an opex window over the page. The video is
 * YouTube's own embedded player (youtube-nocookie, loaded only when you open it): YouTube's terms
 * don't allow playing its streams in another player or covering its controls.
 */
import * as D from '@radix-ui/react-dialog';
import { useQuery } from '@tanstack/react-query';
import { Clapperboard, X } from 'lucide-react';
import { useState } from 'react';
import { trailerEmbedUrl, type Trailer } from '@opex/shared';
import { api } from '@/lib/api';
import { Button, IconButton } from '@/components/ui/Button';
import { ActionButton } from '@/routes/detail/ActionButton';

export function useTrailer(tmdbId: number | null | undefined, kind: 'movie' | 'show' = 'movie') {
  return useQuery({
    queryKey: ['trailer', kind, tmdbId],
    queryFn: () => api.get<Trailer>(`/api/discover/trailer/${kind}/${tmdbId}`),
    enabled: !!tmdbId,
    staleTime: 60 * 60_000,
    retry: false,
  });
}

/** The Watch trailer button for a film's page; nothing when the film has no trailer. */
export function TrailerButton({ tmdbId, title, look = 'action' }: { tmdbId: number | null | undefined; title: string; look?: 'action' | 'glass' }) {
  const q = useTrailer(tmdbId);
  const [open, setOpen] = useState(false);
  const key = q.data?.key;
  if (!key) return null;
  return (
    <>
      {look === 'glass' ? (
        <Button data-testid="watch-trailer" onClick={() => setOpen(true)} variant="glass" size="lg" icon={<Clapperboard className="size-5" />}>
          Watch trailer
        </Button>
      ) : (
        <ActionButton testId="watch-trailer" label="Trailer" fullLabel="Watch trailer" icon={<Clapperboard className="size-5" />} onClick={() => setOpen(true)} />
      )}
      <TrailerDialog open={open} onOpenChange={setOpen} videoKey={key} title={title} />
    </>
  );
}

export function TrailerDialog({ open, onOpenChange, videoKey, title }: { open: boolean; onOpenChange: (o: boolean) => void; videoKey: string; title: string }) {
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-[70] animate-fade-in bg-black/85 backdrop-blur-sm" />
        <D.Content
          className="fixed top-1/2 left-1/2 z-[70] flex w-[min(100%-1.5rem,72rem,(100dvh-7rem)*16/9)] -translate-x-1/2 -translate-y-1/2 animate-pop-in flex-col gap-3 outline-none"
          data-testid="trailer-dialog"
        >
          <div className="flex items-center gap-3 text-white">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium tracking-wider text-white/60 uppercase">Trailer</p>
              <D.Title className="truncate text-lg font-semibold">{title}</D.Title>
            </div>
            <D.Description className="sr-only">The trailer for {title}, played by YouTube.</D.Description>
            <D.Close asChild>
              <IconButton label="Close trailer" className="text-white">
                <X className="size-6" />
              </IconButton>
            </D.Close>
          </div>
          <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-black shadow-pop ring-1 ring-white/10">
            {open ? (
              <iframe
                title={`Trailer: ${title}`}
                src={trailerEmbedUrl(videoKey, window.location.origin)}
                className="absolute inset-0 size-full"
                allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
                allowFullScreen
                // YouTube's embed needs to know which site it's on; opex pages send no referrer otherwise.
                referrerPolicy="strict-origin-when-cross-origin"
                data-testid="trailer-frame"
              />
            ) : null}
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
