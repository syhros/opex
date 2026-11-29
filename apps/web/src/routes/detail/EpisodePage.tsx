/** /episode/:id → redirect to the show page focused on that season (the player accepts episode ids directly). */
import { useParams } from '@tanstack/react-router';
import { useItem } from '@/queries/items';
import { ErrorState, Skeleton } from '@/components/ui/States';
import { ScopedNavigate } from '@/components/ScopedLink';

export function EpisodePage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const q = useItem(Number(id));
  if (q.data?.showId) {
    return <ScopedNavigate to="/show/$id" params={{ id: String(q.data.showId) }} search={{ season: q.data.seasonNumber ?? undefined }} replace />;
  }
  return (
    <div className="page-x pt-[calc(var(--safe-top)+2rem)] lg:pt-12">
      <h1 className="sr-only">Episode</h1>
      {q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : <Skeleton className="h-64 w-full" />}
      {q.data && !q.data.showId ? <p className="mt-4 text-fg-2">This episode isn’t linked to a show.</p> : null}
    </div>
  );
}
