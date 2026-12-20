/**
 * Downloads on this device. Works with no connection and no sign-in: everything it shows comes
 * from this device's storage, so it is where opex opens when the server can't be reached.
 */
import { useEffect, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowDownToLine, ArrowLeft, Pause, Play, RotateCw, Trash2, WifiOff } from 'lucide-react';
import { cn } from '@/lib/cn';
import { episodeCode, formatBytes, formatRuntime, plural } from '@/lib/format';
import { useDocumentTitle } from '@/lib/hooks';
import { isIOSUserAgent } from '@/lib/capabilities';
import { runningFromHomeScreen } from '@/lib/install';
import {
  pauseOffline,
  posterUrl,
  removeOffline,
  resumeOffline,
  storageEstimate,
  useOfflineEntries,
  type OfflineEntry,
} from '@/lib/offline';
import { OFFLINE_QUALITIES } from '@opex/shared';
import { Button, IconButton } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Sheet';
import { EmptyState } from '@/components/ui/States';
import { ProgressBar } from '@/components/media/Bits';
import { entryProgress, entryStatus } from '@/components/offline/OfflineControls';
import { PAGE_TITLE } from '@/components/shell/PageHeader';
import { imageUrl } from '@/lib/images';

function useOnline(): boolean {
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}

export function OfflinePage() {
  useDocumentTitle('Downloads');
  const entries = useOfflineEntries();
  const online = useOnline();
  const [storage, setStorage] = useState<{ used: number; quota: number } | null>(null);
  const [removing, setRemoving] = useState<OfflineEntry | null>(null);
  const sorted = [...entries].sort((a, b) => b.addedAt - a.addedAt);
  const iosBrowser = typeof navigator !== 'undefined' && isIOSUserAgent(navigator.userAgent, navigator.maxTouchPoints ?? 0) && !runningFromHomeScreen();
  const total = entries.reduce((t, e) => t + (e.state === 'done' ? (e.size ?? 0) : e.received), 0);

  useEffect(() => {
    void storageEstimate().then(setStorage);
  }, [entries.length]);

  return (
    <div className="min-h-dvh bg-bg-0 pt-[env(safe-area-inset-top)] pb-[calc(env(safe-area-inset-bottom)+2rem)]" data-testid="offline-page">
      <header className="page-x mx-auto flex max-w-3xl items-center gap-2 py-4">
        <Link to="/" className="-ml-2 inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 text-sm font-medium text-fg-1 hover:text-fg-0">
          <ArrowLeft className="size-4" /> opex
        </Link>
      </header>
      <div className="page-x mx-auto max-w-3xl">
        <h1 className={PAGE_TITLE}>Downloads</h1>
        <p className="mt-1 text-sm text-fg-2">
          {entries.length > 0 ? `${plural(entries.length, 'title')} on this device · ${formatBytes(total)}` : `Films and episodes saved on this device${storage && storage.quota > 0 ? '' : '.'}`}
          {storage && storage.quota > 0 ? ` · ${formatBytes(Math.max(0, storage.quota - storage.used))} free for opex` : ''}
        </p>

        {!online ? (
          <div className="mt-4 flex items-start gap-3 rounded-md border border-line-2 bg-bg-2 p-3 text-sm" role="status">
            <WifiOff className="mt-0.5 size-4 shrink-0 text-fg-2" />
            <span>You’re offline. Downloads play as normal; where you stop is sent to opex when you’re back online.</span>
          </div>
        ) : null}
        {iosBrowser && entries.length > 0 ? (
          <div className="mt-4 rounded-md border border-line-2 bg-bg-2 p-3 text-sm text-fg-1">
            Add opex to your Home Screen to keep these: Safari can clear what a website saves when it isn’t opened for a week.
          </div>
        ) : null}

        {sorted.length === 0 ? (
          <EmptyState icon={<ArrowDownToLine />} title="Nothing downloaded yet" className="py-20">
            Use Download on a film or an episode to watch it without a connection.
          </EmptyState>
        ) : (
          <ul className="mt-6 divide-y divide-line-1" data-testid="offline-list">
            {sorted.map((e) => (
              <OfflineRow key={e.key} entry={e} onRemove={() => setRemoving(e)} />
            ))}
          </ul>
        )}
      </div>

      <Dialog
        open={removing !== null}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={removing?.state === 'done' ? 'Remove this download?' : 'Cancel this download?'}
        testId="offline-remove-dialog"
        footer={
          <div className="flex w-full gap-2">
            <Button className="flex-1" onClick={() => setRemoving(null)}>
              Keep
            </Button>
            <Button
              variant="danger"
              className="flex-1"
              data-testid="offline-remove-confirm"
              onClick={() => {
                if (removing) void removeOffline(removing.key);
                setRemoving(null);
              }}
            >
              Remove
            </Button>
          </div>
        }
      >
        <p className="text-sm text-fg-1">{removing ? `${titleOf(removing)} will be deleted from this device. You can download it again later.` : null}</p>
      </Dialog>
    </div>
  );
}

function titleOf(e: OfflineEntry): string {
  return e.item.kind === 'episode' && e.item.showTitle ? `${e.item.showTitle} · ${e.item.title}` : e.item.title;
}

function OfflineRow({ entry: e, onRemove }: { entry: OfflineEntry; onRemove: () => void }) {
  const navigate = useNavigate();
  const done = e.state === 'done';
  const isEp = e.item.kind === 'episode';
  const quality = OFFLINE_QUALITIES.find((q) => q.id === e.quality);
  const play = () => void navigate({ to: '/offline/watch/$key', params: { key: e.key } });
  const watchedPart = done && e.durationS > 0 && e.positionS > 0 ? e.positionS / e.durationS : 0;
  return (
    <li className="flex items-center gap-3 py-3 sm:gap-4" data-testid="offline-row" data-state={e.state}>
      <button
        type="button"
        onClick={done ? play : undefined}
        disabled={!done}
        aria-label={done ? `Play ${titleOf(e)}` : undefined}
        className={cn('relative shrink-0 overflow-hidden rounded-md bg-bg-2', isEp ? 'aspect-video w-28 sm:w-36' : 'aspect-[2/3] w-16 sm:w-20')}
      >
        <EntryArt e={e} />
        {done ? (
          <span className="absolute inset-0 grid place-items-center bg-black/20">
            <span className="glass grid size-8 place-items-center rounded-pill border border-white/20 text-white">
              <Play className="size-3.5 translate-x-px fill-current" />
            </span>
          </span>
        ) : null}
        {watchedPart > 0.01 ? <ProgressBar value={watchedPart} className="absolute inset-x-1.5 bottom-1.5" /> : null}
      </button>
      <div className="min-w-0 flex-1">
        {isEp ? (
          <p className="truncate text-xs text-fg-2">
            {[e.item.showTitle, episodeCode(e.item.seasonNumber, e.item.episodeNumber, e.item.episodeEnd)].filter(Boolean).join(' · ')}
          </p>
        ) : null}
        <p className="truncate text-sm font-semibold">{e.item.title}</p>
        <p className={cn('mt-0.5 text-xs', e.state === 'failed' ? 'line-clamp-3 text-danger' : 'truncate text-fg-2')}>
          {done
            ? [quality?.label, formatBytes(e.size), formatRuntime(e.item.runtimeMin)].filter(Boolean).join(' · ')
            : entryStatus(e)}
        </p>
        {!done && e.state !== 'failed' ? <ProgressBar value={entryProgress(e)} label="Download progress" className="mt-2 h-1" /> : null}
      </div>
      <div className="flex shrink-0 items-center">
        {done ? null : e.state === 'paused' || e.state === 'failed' ? (
          <IconButton label={e.state === 'failed' ? 'Try again' : 'Resume'} onClick={() => resumeOffline(e.key)}>
            <RotateCw className="size-4" />
          </IconButton>
        ) : (
          <IconButton label="Pause" onClick={() => pauseOffline(e.key)}>
            <Pause className="size-4" />
          </IconButton>
        )}
        <IconButton label={done ? `Remove ${e.item.title}` : `Cancel ${e.item.title}`} onClick={onRemove} data-testid="offline-remove">
          <Trash2 className="size-4" />
        </IconButton>
      </div>
    </li>
  );
}

/** The kept poster once the download is done; before that (or if it wasn't kept), the server's, while it can be reached. */
function EntryArt({ e }: { e: OfflineEntry }) {
  const [failed, setFailed] = useState(false);
  const art = e.item.kind === 'episode' ? (e.item.still ?? e.item.poster) : e.item.poster;
  const src = e.poster ? posterUrl(e.key) : art && !failed ? imageUrl(art.id, e.item.kind === 'episode' ? 480 : 342, 'jpeg', null) : null;
  if (!src) return null;
  return <img src={src} alt="" onError={() => setFailed(true)} className="absolute inset-0 size-full object-cover" />;
}
