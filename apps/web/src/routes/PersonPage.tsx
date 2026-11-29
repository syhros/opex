import { useParams } from '@tanstack/react-router';
import { BackButton } from '@/components/shell/BackButton';
import { useState } from 'react';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/format';
import { useDocumentTitle } from '@/lib/hooks';
import { usePerson } from '@/queries/items';
import { Artwork } from '@/components/media/Artwork';
import { PosterCard, PosterSkeleton } from '@/components/media/Cards';
import { ErrorState, Skeleton } from '@/components/ui/States';

export function PersonPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const q = usePerson(Number(id));
  useDocumentTitle(q.data?.name);
  const [more, setMore] = useState(false);

  if (q.isError)
    return (
      <div className="page-x pt-[calc(var(--safe-top)+2rem)] lg:pt-10">
        <h1 className="sr-only">Person</h1>
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </div>
    );
  const p = q.data;
  return (
    <div className="page-x pt-[calc(var(--safe-top)+1.5rem)] lg:pt-10">
      <BackButton />
      <div className="flex flex-col items-center gap-6 sm:flex-row sm:items-start">
        <div className="w-36 shrink-0 sm:w-44">
          {p ? (
            <Artwork
              image={p.profile}
              alt={p.name}
              aspect="poster"
              sizes="176px"
              width={320}
              priority
              fallback={<span className="text-4xl font-semibold text-fg-2">{p.name.slice(0, 1)}</span>}
            />
          ) : (
            <Skeleton className="aspect-[2/3]" />
          )}
        </div>
        <div className="min-w-0 flex-1 text-center sm:text-left">
          {p ? (
            <>
              <h1 className="text-3xl font-bold">{p.name}</h1>
              <p className="mt-1 text-sm text-fg-2">
                {[p.knownFor, p.birthday ? `Born ${formatDate(p.birthday)}` : null, p.placeOfBirth].filter(Boolean).join(' · ')}
              </p>
              {p.biography ? (
                <div className="mt-4 max-w-3xl text-left">
                  <p className={cn('text-base whitespace-pre-line text-fg-1', !more && 'line-clamp-3')}>{p.biography}</p>
                  {p.biography.length > 280 ? (
                    <button type="button" onClick={() => setMore((m) => !m)} className="mt-1 text-sm font-semibold hover:text-accent-text">
                      {more ? 'Less' : 'More'}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : (
            <>
              <h1 className="sr-only">Loading</h1>
              <Skeleton className="mx-auto h-8 w-56 sm:mx-0" />
              <Skeleton className="mt-3 h-4 w-full max-w-xl" />
              <Skeleton className="mt-2 h-4 w-4/5 max-w-lg" />
            </>
          )}
        </div>
      </div>
      <h2 className="mt-10 mb-4 text-xl font-semibold">In your library</h2>
      <div className="grid grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-8">
        {p
          ? p.items.map((it) => <PosterCard key={it.id} item={it} subtitle={[it.year, it.character ?? it.job].filter(Boolean).join(' · ')} />)
          : Array.from({ length: 6 }, (_, i) => <PosterSkeleton key={i} />)}
      </div>
      {p && p.items.length === 0 ? <p className="text-fg-2">Nothing of theirs in your library yet.</p> : null}
    </div>
  );
}
