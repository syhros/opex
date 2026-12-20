import { useQueryClient } from '@tanstack/react-query';
import { Check, History, Trash2 } from 'lucide-react';
import type { ItemSummary } from '@opex/shared';
import { useState } from 'react';
import { plural } from '@/lib/format';
import { useDocumentTitle } from '@/lib/hooks';
import { qk } from '@/lib/queryKeys';
import { useContinue, useHome, useRemoveFromContinue, useSetWatched, undoRemoveFromContinue } from '@/queries/items';
import { HomeRowView } from '@/routes/home/HomePage';
import { PageHeader } from '@/components/shell/PageHeader';
import { LandscapeCard, LandscapeSkeleton } from '@/components/media/Cards';
import { Button } from '@/components/ui/Button';
import { EmptyState, ErrorState } from '@/components/ui/States';
import { toast } from '@/lib/toast';

export function ContinuePage() {
  useDocumentTitle('Continue Watching');
  const q = useContinue();
  const remove = useRemoveFromContinue();
  const setWatched = useSetWatched();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());

  const toggle = (id: number) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const removeItems = async (items: ItemSummary[]) => {
    await Promise.allSettled(items.map((i) => remove.mutateAsync(i)));
    void qc.invalidateQueries({ queryKey: qk.home });
    toast({
      title: items.length === 1 ? 'Removed from Continue Watching' : `Removed ${plural(items.length, 'item')}`,
      action: { label: 'Undo', onClick: () => void Promise.all(items.map((i) => undoRemoveFromContinue(qc, i))) },
    });
  };

  const markWatched = async (list: ItemSummary[]) => {
    const results = await Promise.allSettled(list.map((i) => setWatched.mutateAsync({ itemId: i.id, watched: true })));
    const failed = results.filter((r) => r.status === 'rejected').length;
    if (failed) toast({ title: `Couldn’t mark ${plural(failed, 'item')} as watched`, variant: 'error' });
    else toast({ title: list.length === 1 ? `Marked ${list[0]!.kind === 'episode' ? (list[0]!.showTitle ?? list[0]!.title) : list[0]!.title} as watched` : `Marked ${plural(list.length, 'item')} as watched` });
  };

  const items = q.data ?? [];
  return (
    <>
      <div className="page-x pt-[calc(var(--safe-top)+1.25rem)] lg:pt-8">
      <PageHeader title="Continue Watching">
        {items.length > 0 ? (
          <Button
            size="sm"
            variant={editing ? 'primary' : 'secondary'}
            onClick={() => {
              setEditing((e) => !e);
              setSelected(new Set());
            }}
          >
            {editing ? 'Done' : 'Edit'}
          </Button>
        ) : null}
      </PageHeader>
      {editing ? (
        <div className="sticky top-[calc(var(--safe-top)+0.5rem)] z-20 mb-4 flex items-center justify-between gap-3 rounded-lg border border-line-2 bg-glass-strong px-4 py-2 glass lg:top-[calc(var(--topnav-h)+0.5rem)]">
          <span className="text-sm text-fg-1">{selected.size ? `${selected.size} selected` : 'Select items to mark watched or remove'}</span>
          <div className="flex gap-2">
            <Button size="sm" variant="ghost" onClick={() => setSelected(selected.size === items.length ? new Set() : new Set(items.map((i) => i.id)))}>
              {selected.size === items.length ? 'Select none' : 'Select all'}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={selected.size === 0}
              icon={<Check className="size-4" />}
              onClick={() => {
                void markWatched(items.filter((i) => selected.has(i.id)));
                setSelected(new Set());
                setEditing(false);
              }}
            >
              Mark watched
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={selected.size === 0}
              icon={<Trash2 className="size-4" />}
              onClick={() => {
                void removeItems(items.filter((i) => selected.has(i.id)));
                setSelected(new Set());
                setEditing(false);
              }}
            >
              Remove
            </Button>
          </div>
        </div>
      ) : null}
      {q.isPending ? (
        <div className="grid grid-cols-1 gap-x-4 gap-y-6 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
          {Array.from({ length: 6 }, (_, i) => (
            <LandscapeSkeleton key={i} />
          ))}
        </div>
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState icon={<History />} title="Nothing in progress">
          Start a film or an episode and it’ll show up here, on every device.
        </EmptyState>
      ) : (
        <div className="grid grid-cols-1 gap-x-4 gap-y-6 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
          {items.map((item) =>
            editing ? (
              <LandscapeCard key={item.id} item={item} splash selected={selected.has(item.id)} onSelect={() => toggle(item.id)} />
            ) : (
              <LandscapeCard key={item.id} item={item} play splash onRemove={() => void removeItems([item])} />
            ),
          )}
        </div>
      )}
      </div>
      {/* A short list left the page mostly empty: carry on with what's new instead. */}
      {!q.isPending && items.length < 4 && !editing ? <DiscoverMore /> : null}
    </>
  );
}

/** What's been added lately (Home's rows), under a short Continue Watching list. */
function DiscoverMore() {
  const home = useHome();
  const rows = (home.data?.rows ?? []).filter((r) => (r.kind === 'recent-movies' || r.kind === 'recent-episodes') && r.items.length > 0);
  if (!rows.length) return null;
  return (
    <section className="mt-10" aria-label="Discover more" data-testid="continue-discover">
      {rows.map((row) => (
        <HomeRowView key={row.id} row={row} />
      ))}
    </section>
  );
}
