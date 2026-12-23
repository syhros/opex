/**
 * Download to this device: the button on a film's page, the small one on each episode row, and
 * "Download season". Each opens one dialog: pick a quality, or see how the download is doing.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowDownToLine, Check, CircleCheck, Pause, Play, RotateCw, Trash2 } from 'lucide-react';
import { OFFLINE_QUALITIES, ORIGINAL_FALLBACK, offlineQuality, offlineQualityLabel, offlineSizeEstimate, type ItemSummary, type OfflinePlan, type OfflineQuality } from '@opex/shared';
import { cn } from '@/lib/cn';
import { formatBytes, plural } from '@/lib/format';
import { runningFromHomeScreen } from '@/lib/install';
import { getOfflineDevice, isIOSUserAgent } from '@/lib/capabilities';
import { api, asArray, errorMessage } from '@/lib/api';
import {
  offlineSupported,
  pauseOffline,
  preferredQuality,
  removeOffline,
  resumeOffline,
  saveOffline,
  useOfflineEntries,
  useOfflineEntry,
  type OfflineEntry,
} from '@/lib/offline';
import { toast } from '@/lib/toast';
import { currentScope } from '@/lib/serverScope';
import { Button, IconButton } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Sheet';
import { ProgressBar } from '@/components/media/Bits';
import { ActionButton } from '@/routes/detail/ActionButton';

/** 0–1 across both halves: the server making the copy, then this device fetching it. */
export function entryProgress(e: OfflineEntry): number {
  if (e.state === 'done') return 1;
  if (e.size && e.prepared >= 1) return Math.min(1, e.received / e.size);
  return e.prepared;
}

export function entryStatus(e: OfflineEntry): string {
  const pct = `${Math.floor(entryProgress(e) * 100)}%`;
  switch (e.state) {
    case 'done':
      return `Downloaded · ${formatBytes(e.size)}`;
    case 'preparing':
      return e.prepared > 0 ? `Getting it ready · ${pct}` : 'Waiting for the server';
    case 'downloading':
      if (e.received === 0) return `Waiting to download${e.size ? ` · ${formatBytes(e.size)}` : ''}`;
      return `Downloading · ${pct}${e.size ? ` of ${formatBytes(e.size)}` : ''}`;
    case 'paused':
      return `Paused · ${pct}`;
    case 'failed':
      return e.error ?? 'Download failed';
  }
}

/**
 * How "Original video" is offered for these titles, or null when this device could keep none of
 * them. A title that's too big (or whose picture needs work on any device) is still offered, and
 * says it will be converted.
 */
export function originalChoice(plans: OfflinePlan[]): { note: string; warn: boolean } | null {
  const kept = plans.filter((p) => p.original.kept);
  const converted = plans.filter((p) => !p.original.kept);
  if (converted.length > 0 && kept.length === 0 && converted.every((p) => p.original.why === 'device')) return null;
  if (plans.length === 0) return null;
  const fallback = offlineQuality(ORIGINAL_FALLBACK).note;
  if (plans.length === 1) {
    const o = plans[0]!.original;
    if (o.kept) return { note: o.convertsAudio ? 'The picture as it is, the sound converted. Ready soonest.' : 'As it is, nothing converted. Ready soonest.', warn: false };
    const why = o.why === 'size' ? `Too big to keep as it is${o.bitrate ? ` (${Math.round(o.bitrate / 1e6)} Mbps)` : ''}` : 'This picture can’t be kept as it is';
    return { note: `${why}: it will be converted to ${fallback}, like ${offlineQualityLabel(ORIGINAL_FALLBACK)}.`, warn: true };
  }
  if (converted.length === 0) return { note: 'The picture as it is. Ready soonest.', warn: false };
  const reasons = new Set(converted.map((p) => p.original.why));
  const why = reasons.size > 1 ? '' : reasons.has('size') ? ' (too big to keep)' : reasons.has('device') ? ' (this device can’t play them as they are)' : '';
  if (kept.length === 0) return { note: `All ${converted.length} will be converted to ${fallback}${why}.`, warn: true };
  return { note: `${kept.length} of ${plans.length} as they are. ${converted.length} will be converted to ${fallback}${why}.`, warn: true };
}

// Not friends' titles: their server makes the copies, and it refuses linked servers this.
const canOffer = (item: ItemSummary) => offlineSupported() && currentScope() === null && !item.remote && (item.kind === 'movie' || item.kind === 'episode');

/** A film's page: next to Watchlist and Watched. */
/**
 * A title page's Download button, with its progress. `onlyWhenStarted`: nothing until a download
 * exists (starting one is in the page's More menu, which opens this button's dialog through
 * `open`/`onOpenChange`).
 */
export function OfflineButton({
  item,
  onlyWhenStarted,
  open: openProp,
  onOpenChange,
}: {
  item: ItemSummary;
  onlyWhenStarted?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const entry = useOfflineEntry(item.id);
  const [openState, setOpenState] = useState(false);
  const open = openProp ?? openState;
  const setOpen = onOpenChange ?? setOpenState;
  if (!canOffer(item)) return null;
  if (onlyWhenStarted && !entry) return <OfflineDialog open={open} onOpenChange={setOpen} items={[item]} entry={entry} />;
  const icon = !entry ? (
    <ArrowDownToLine className="size-5" />
  ) : entry.state === 'done' ? (
    <CircleCheck className="size-5 text-accent-text" />
  ) : (
    <ProgressRing value={entryProgress(entry)} className="size-5" paused={entry.state === 'paused' || entry.state === 'failed'} />
  );
  return (
    <>
      <ActionButton
        testId="offline-button"
        label={!entry ? 'Download' : entry.state === 'done' ? 'Downloaded' : entry.state === 'failed' ? 'Failed' : `${Math.floor(entryProgress(entry) * 100)}%`}
        fullLabel={!entry ? 'Download to this device' : entryStatus(entry)}
        pressed={entry?.state === 'done'}
        icon={icon}
        onClick={() => setOpen(true)}
      />
      <OfflineDialog open={open} onOpenChange={setOpen} items={[item]} entry={entry} />
    </>
  );
}

/** Whether More should offer "Download to this device": it can be offered and hasn't been started. */
export function useOfferOffline(item: ItemSummary): boolean {
  const entry = useOfflineEntry(item.id);
  return canOffer(item) && !entry;
}

/** An episode row: a small download button by its menu. */
export function OfflineIconButton({ item, className }: { item: ItemSummary; className?: string }) {
  const entry = useOfflineEntry(item.id);
  const [open, setOpen] = useState(false);
  if (!canOffer(item)) return null;
  return (
    <>
      <IconButton
        label={!entry ? `Download ${item.title}` : `${item.title}: ${entryStatus(entry)}`}
        size="sm"
        className={className}
        onClick={() => setOpen(true)}
        data-testid="offline-episode"
      >
        {!entry ? (
          <ArrowDownToLine className="size-4" />
        ) : entry.state === 'done' ? (
          <CircleCheck className="size-4 text-accent-text" />
        ) : (
          <ProgressRing value={entryProgress(entry)} className="size-4" paused={entry.state !== 'downloading' && entry.state !== 'preparing'} />
        )}
      </IconButton>
      <OfflineDialog open={open} onOpenChange={setOpen} items={[item]} entry={entry} />
    </>
  );
}

/** A season's header: download every episode not already saved. */
export function SeasonDownloadButton({ episodes, label }: { episodes: ItemSummary[]; label: string }) {
  const all = useOfflineEntries();
  const [open, setOpen] = useState(false);
  const playable = episodes.filter(canOffer);
  if (playable.length === 0) return null;
  const missing = playable.filter((ep) => !all.some((e) => e.itemId === ep.id));
  if (missing.length === 0) {
    return (
      <span className="inline-flex items-center gap-1.5 text-sm text-fg-2" data-testid="season-downloaded">
        <Check className="size-4" /> Season downloaded
      </span>
    );
  }
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        icon={<ArrowDownToLine className="size-4" />}
        onClick={() => setOpen(true)}
        aria-label={`Download ${missing.length === playable.length ? label : `${missing.length} more episodes`}`}
        data-testid="season-download"
      >
        {missing.length === playable.length ? (
          <>
            <span>
              Download<span className="hidden sm:inline"> season</span>
            </span>
          </>
        ) : (
          `Download ${missing.length} more`
        )}
      </Button>
      <OfflineDialog open={open} onOpenChange={setOpen} items={missing} entry={null} groupLabel={label} />
    </>
  );
}

function OfflineDialog({
  open,
  onOpenChange,
  items,
  entry,
  groupLabel,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: ItemSummary[];
  entry: OfflineEntry | null;
  groupLabel?: string;
}) {
  const navigate = useNavigate();
  const [quality, setQuality] = useState<OfflineQuality>(preferredQuality);
  const [busy, setBusy] = useState(false);
  const durationS = items.reduce((t, i) => t + (i.runtimeMin ?? 0) * 60, 0);
  // What each choice would make, from the files themselves.
  const ids = items.map((i) => i.id);
  const plan = useQuery({
    queryKey: ['offline-plan', ids],
    queryFn: async () => asArray<OfflinePlan>(await api.post<unknown>('/api/offline/plan', { itemIds: ids, device: getOfflineDevice() })),
    enabled: open && !entry && ids.length > 0,
    staleTime: 30_000,
    retry: false,
  });
  const plans = plan.data ?? [];
  const original = originalChoice(plans);
  // Kept from last time, but not on offer for this title.
  const chosen: OfflineQuality = quality === 'original' && plan.isFetched && !original ? ORIGINAL_FALLBACK : quality;
  const sizeOf = (q: OfflineQuality) => (plans.length > 0 ? plans.reduce((t, p) => t + p.sizes[q], 0) : q === 'original' ? 0 : offlineSizeEstimate(durationS, q));
  const choices: { id: OfflineQuality; label: string; note: string; warn?: boolean }[] = [
    ...(original ? [{ id: 'original' as const, label: offlineQualityLabel('original'), ...original }] : []),
    ...OFFLINE_QUALITIES,
  ];
  const iosBrowser = typeof navigator !== 'undefined' && isIOSUserAgent(navigator.userAgent, navigator.maxTouchPoints ?? 0) && !runningFromHomeScreen();

  if (entry) {
    const title = entry.item.kind === 'episode' ? `${entry.item.showTitle ?? ''} · ${entry.item.title}` : entry.item.title;
    return (
      <Dialog
        open={open}
        onOpenChange={onOpenChange}
        title={title}
        description={entryStatus(entry)}
        testId="offline-dialog"
        footer={
          <div className="flex w-full flex-col gap-2">
            {entry.state === 'done' ? (
              <Button
                variant="primary"
                className="w-full"
                icon={<Play className="size-4 fill-current" />}
                onClick={() => {
                  onOpenChange(false);
                  void navigate({ to: '/offline/watch/$key', params: { key: entry.key } });
                }}
              >
                Play download
              </Button>
            ) : entry.state === 'paused' || entry.state === 'failed' ? (
              <Button variant="primary" className="w-full" icon={<RotateCw className="size-4" />} onClick={() => resumeOffline(entry.key)}>
                {entry.state === 'failed' ? 'Try again' : 'Resume'}
              </Button>
            ) : (
              <Button className="w-full" icon={<Pause className="size-4" />} onClick={() => pauseOffline(entry.key)}>
                Pause
              </Button>
            )}
            <Button
              variant="ghost"
              className="w-full text-danger"
              icon={<Trash2 className="size-4" />}
              onClick={() => {
                onOpenChange(false);
                void removeOffline(entry.key);
                toast({ title: entry.state === 'done' ? 'Download removed' : 'Download cancelled', description: entry.item.title });
              }}
            >
              {entry.state === 'done' ? 'Remove download' : 'Cancel download'}
            </Button>
          </div>
        }
      >
        {entry.state !== 'done' ? <ProgressBar value={entryProgress(entry)} label="Download progress" className="mb-4 h-1.5" /> : null}
        <p className="text-sm text-fg-2">
          {entry.state === 'done'
            ? 'Plays without a connection. Where you stop is sent to opex the next time you’re online.'
            : 'Keep opex open while it downloads: your phone pauses it when you switch apps or lock the screen, and it carries on when you come back.'}
        </p>
        <Link to="/offline" className="mt-3 inline-block text-sm font-medium text-accent-text hover:underline" onClick={() => onOpenChange(false)}>
          All downloads
        </Link>
      </Dialog>
    );
  }

  const start = async () => {
    setBusy(true);
    try {
      await saveOffline(items, chosen);
      onOpenChange(false);
      toast({ title: 'Downloading', description: groupLabel ?? items[0]?.title ?? '' });
    } catch (err) {
      toast({ title: 'Couldn’t start the download', description: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={groupLabel ? `Download ${groupLabel}` : 'Download to this device'}
      description={
        groupLabel
          ? `${plural(items.length, 'episode')} to watch without a connection.`
          : 'Watch it without a connection. Converting it to High, Standard or Data saver takes a while for big files.'
      }
      testId="offline-dialog"
      footer={
        <Button variant="primary" className="w-full" loading={busy} icon={<ArrowDownToLine className="size-4" />} onClick={() => void start()} data-testid="offline-start">
          Download
        </Button>
      }
    >
      <div role="radiogroup" aria-label="Quality" className="flex flex-col gap-2">
        {choices.map((q) => (
          <button
            key={q.id}
            type="button"
            role="radio"
            aria-checked={chosen === q.id}
            data-testid={`offline-quality-${q.id}`}
            onClick={() => setQuality(q.id)}
            className={cn(
              'flex items-center gap-3 rounded-md border px-4 py-3 text-left transition-colors',
              chosen === q.id ? 'border-accent bg-accent-soft' : 'border-line-2 hover:bg-bg-2',
            )}
          >
            <span className={cn('grid size-5 shrink-0 place-items-center rounded-full border-2', chosen === q.id ? 'border-accent' : 'border-line-2')}>
              {chosen === q.id ? <span className="size-2.5 rounded-full bg-accent" /> : null}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold">{q.label}</span>
              <span className={cn('block text-xs', q.warn ? 'text-fg-1' : 'text-fg-2')}>{q.note}</span>
            </span>
            {sizeOf(q.id) > 0 ? <span className="tabular shrink-0 text-xs text-fg-2">about {formatBytes(sizeOf(q.id))}</span> : null}
          </button>
        ))}
      </div>
      {iosBrowser ? (
        <p className="mt-4 rounded-md bg-bg-2 p-3 text-sm text-fg-1">
          Add opex to your Home Screen first: Safari can clear what a website saves if you don’t open it for a week.
        </p>
      ) : null}
    </Dialog>
  );
}

/** A small ring that fills as the download goes. */
export function ProgressRing({ value, className, paused }: { value: number; className?: string; paused?: boolean }) {
  const r = 9;
  const c = 2 * Math.PI * r;
  return (
    <svg viewBox="0 0 24 24" className={cn('-rotate-90', className)} role="img" aria-label={`${Math.floor(value * 100)}% downloaded`}>
      <circle cx="12" cy="12" r={r} fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2.5" />
      <circle
        cx="12"
        cy="12"
        r={r}
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={c * (1 - Math.max(0.02, value))}
        className={paused ? 'text-fg-2' : 'text-accent-text'}
      />
    </svg>
  );
}

/** Settings: a way in to the downloads on this device. */
export function DownloadsCard({ className }: { className?: string }) {
  const all = useOfflineEntries();
  if (!offlineSupported()) return null;
  const done = all.filter((e) => e.state === 'done');
  const going = all.length - done.length;
  const size = done.reduce((t, e) => t + (e.size ?? 0), 0);
  return (
    <Link
      to="/offline"
      data-testid="downloads-card"
      className={cn('flex items-center gap-3 rounded-lg border border-line-2 bg-bg-1 p-4 transition-colors hover:bg-bg-2', className)}
    >
      <span className="grid size-10 shrink-0 place-items-center rounded-md bg-bg-3 text-fg-1">
        <ArrowDownToLine className="size-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-base font-semibold">Downloads on this device</span>
        <span className="block text-sm text-fg-2">
          {all.length === 0
            ? 'Watch films and episodes without a connection.'
            : [done.length ? `${plural(done.length, 'title')} · ${formatBytes(size)}` : null, going ? `${going} downloading` : null].filter(Boolean).join(' · ')}
        </span>
      </span>
    </Link>
  );
}
