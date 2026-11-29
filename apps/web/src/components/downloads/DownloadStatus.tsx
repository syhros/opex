/**
 * A download's progress on a title's page: the bar, speed and time left, whether it can be
 * watched yet (the rest has to arrive 5 minutes before playback catches up), and, for
 * admins, pause / resume / remove.
 */
import { useNavigate } from '@tanstack/react-router';
import {
  AlertTriangle,
  Check,
  Clock,
  Download,
  MoreHorizontal,
  Pause,
  Play,
  Trash2,
  X,
} from 'lucide-react';
import { useState } from 'react';
import type { DownloadFileInfo, DownloadInfo } from '@opex/shared';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatBytes, formatDuration } from '@/lib/format';
import { toast } from '@/lib/toast';
import { useDownloadAction } from '@/queries/downloads';
import { Button, IconButton, Spinner } from '@/components/ui/Button';
import {
  DropdownContent,
  DropdownItem,
  DropdownMenu,
  DropdownSeparator,
  DropdownTrigger,
} from '@/components/ui/Menu';
import { Dialog } from '@/components/ui/Sheet';

export const STATE_LABEL: Record<DownloadInfo['state'], string> = {
  adding: 'Starting…',
  metadata: 'Getting the torrent’s details…',
  downloading: 'Downloading',
  stalled: 'Waiting for peers',
  paused: 'Paused',
  completed: 'Downloaded',
  error: 'Problem',
};

export function formatEta(s: number | null): string | null {
  if (s === null) return null;
  if (s < 60) return 'under a minute left';
  return `${formatDuration(s)} left`;
}

export function formatSpeed(bps: number): string {
  return `${formatBytes(bps)}/s`;
}

const pct = (p: number) => `${Math.floor(p * 1000) / 10}%`;

export function ProgressBar({
  value,
  className,
  tone = 'accent',
}: {
  value: number;
  className?: string;
  tone?: 'accent' | 'muted' | 'danger';
}) {
  return (
    <div
      className={cn('h-1.5 w-full overflow-hidden rounded-pill bg-bg-4', className)}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value * 100)}
    >
      <div
        className={cn(
          'h-full rounded-pill transition-[width] duration-500',
          tone === 'danger' ? 'bg-danger' : tone === 'muted' ? 'bg-fg-2' : 'bg-accent',
        )}
        style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%` }}
      />
    </div>
  );
}

function fileLabel(f: DownloadFileInfo): string {
  if (f.season !== null && f.episode !== null)
    return `S${String(f.season).padStart(2, '0')}E${String(f.episode).padStart(2, '0')}`;
  return f.path.split(/[\\/]/).pop() ?? f.path;
}

export function DownloadStatus({
  downloads,
  isAdmin,
}: {
  downloads: DownloadInfo[];
  isAdmin: boolean;
}) {
  if (!downloads.length) return null;
  return (
    <div className="mt-5 flex max-w-xl flex-col gap-3" data-testid="download-status">
      {downloads.map((d) => (
        <DownloadCard key={d.id} d={d} isAdmin={isAdmin} />
      ))}
    </div>
  );
}

export function DownloadCard({
  d,
  isAdmin,
  compact,
}: {
  d: DownloadInfo;
  isAdmin: boolean;
  compact?: boolean;
}) {
  const navigate = useNavigate();
  const action = useDownloadAction();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const done = d.state === 'completed';
  const eta = formatEta(d.etaS);
  const movieFile = d.kind === 'movie' ? d.files[0] : undefined;
  const run = (a: 'pause' | 'resume' | 'remove' | 'delete') =>
    action.mutate(
      { id: d.id, action: a },
      {
        onSuccess: () => {
          if (a === 'remove')
            toast({
              title: 'Removed from qBittorrent',
              description: 'Files already downloaded stay where they are.',
            });
          if (a === 'delete') toast({ title: 'Download and its files deleted' });
        },
        onError: (e) =>
          toast({ title: 'That didn’t work', description: errorMessage(e), variant: 'error' }),
      },
    );
  const watch = (f: DownloadFileInfo) =>
    f.itemId && void navigate({ to: '/watch/$itemId', params: { itemId: String(f.itemId) } });

  return (
    <section
      className={cn('glass rounded-lg border border-line-2 p-3.5', compact && 'bg-bg-1')}
      data-testid="download-card"
      data-state={d.state}
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-3">
            <p className="flex min-w-0 items-center gap-2 text-sm font-semibold text-fg-0">
              {done ? (
                <Check className="size-4 shrink-0 text-success" />
              ) : d.state === 'error' ? (
                <AlertTriangle className="size-4 shrink-0 text-danger" />
              ) : (
                <Download className="size-4 shrink-0 text-accent" />
              )}
              <span className="truncate">
                {STATE_LABEL[d.state]}
                {d.season !== null ? (
                  <span className="font-normal text-fg-2">
                    {' · '}
                    {d.season === 0 ? 'Specials' : `Season ${d.season}`}
                    {d.episode !== null ? `, episode ${d.episode}` : ''}
                  </span>
                ) : null}
              </span>
            </p>
            {!done ? (
              <span className="tabular shrink-0 text-sm font-semibold text-fg-0">
                {pct(d.progress)}
              </span>
            ) : null}
          </div>
          {!done ? (
            <ProgressBar
              value={d.progress}
              className="mt-2 h-2"
              tone={
                d.state === 'error'
                  ? 'danger'
                  : d.state === 'paused' || d.state === 'stalled'
                    ? 'muted'
                    : 'accent'
              }
            />
          ) : null}
          <p className="tabular mt-1.5 flex flex-wrap gap-x-2 gap-y-0.5 text-xs text-fg-2">
            {[
              !done && d.downloadBps > 0 ? formatSpeed(d.downloadBps) : null,
              !done && eta ? eta : null,
              !done && d.state !== 'error' ? `${d.seeds} seed${d.seeds === 1 ? '' : 's'}` : null,
              formatBytes(d.size),
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {d.error ? (
            <p className="mt-2 rounded-md border border-danger/30 bg-danger/10 px-2.5 py-2 text-xs leading-relaxed text-fg-0">
              {d.error}
            </p>
          ) : null}

          {movieFile && !done && d.state !== 'error' ? (
            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
              {movieFile.canWatch ? (
                <>
                  <Button
                    size="sm"
                    variant="primary"
                    icon={<Play className="size-4 fill-current" />}
                    onClick={() => watch(movieFile)}
                    data-testid="download-watch"
                  >
                    Watch now
                  </Button>
                  <span className="text-xs text-fg-1">It keeps downloading ahead of you.</span>
                </>
              ) : (
                <span
                  className="flex items-center gap-1.5 text-xs text-fg-1"
                  data-testid="download-watch-note"
                >
                  {/^(Adding|Working|Waiting)/.test(movieFile.watchNote ?? '') ? (
                    <Spinner className="size-3.5" />
                  ) : (
                    <Clock className="size-3.5" />
                  )}
                  {movieFile.watchNote}
                </span>
              )}
            </div>
          ) : null}

          {d.kind === 'show' && d.files.length && !done ? (
            <ul className="mt-2.5 flex flex-col gap-1.5">
              {d.files.map((f) => (
                <li key={f.path} className="flex items-center gap-2 text-xs">
                  <span className="tabular w-16 shrink-0 font-medium text-fg-1">
                    {fileLabel(f)}
                  </span>
                  <ProgressBar value={f.progress} className="h-1 flex-1" />
                  {f.canWatch && f.itemId ? (
                    <button
                      type="button"
                      onClick={() => watch(f)}
                      className="shrink-0 font-semibold text-accent hover:underline"
                    >
                      Watch
                    </button>
                  ) : (
                    <span
                      className="w-28 shrink-0 truncate text-right text-fg-2"
                      title={f.watchNote ?? ''}
                    >
                      {f.progress >= 1 ? 'Done' : pct(f.progress)}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
          {!compact ? (
            <p className="mt-2 truncate text-2xs text-fg-3" title={d.releaseTitle}>
              {d.releaseTitle}
            </p>
          ) : null}
        </div>
        {isAdmin ? (
          <DropdownMenu>
            <DropdownTrigger asChild>
              <IconButton label="Download options" size="sm" disabled={action.isPending}>
                <MoreHorizontal className="size-5" />
              </IconButton>
            </DropdownTrigger>
            <DropdownContent align="end">
              {!done && d.state !== 'error' ? (
                d.state === 'paused' ? (
                  <DropdownItem icon={<Play />} onSelect={() => run('resume')}>
                    Resume
                  </DropdownItem>
                ) : (
                  <DropdownItem icon={<Pause />} onSelect={() => run('pause')}>
                    Pause
                  </DropdownItem>
                )
              ) : null}
              <DropdownItem icon={<X />} onSelect={() => run('remove')}>
                {done ? 'Stop seeding and forget' : 'Remove from qBittorrent'}
              </DropdownItem>
              <DropdownSeparator />
              <DropdownItem icon={<Trash2 />} onSelect={() => setConfirmDelete(true)}>
                Delete the files too
              </DropdownItem>
            </DropdownContent>
          </DropdownMenu>
        ) : null}
      </div>
      <Dialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="Delete this download?"
        description="qBittorrent removes the torrent and deletes its files from your library folder. This can’t be undone."
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                setConfirmDelete(false);
                run('delete');
              }}
            >
              Delete files
            </Button>
          </div>
        }
      >
        <p className="break-all text-sm text-fg-1">{d.targetPath ?? d.releaseTitle}</p>
      </Dialog>
    </section>
  );
}

/** For a library film or episode that's still downloading: whether Play should wait, and why. */
export function playGate(
  downloads: DownloadInfo[],
  itemId: number | null | undefined,
): { blocked: boolean; note: string | null } {
  if (!itemId) return { blocked: false, note: null };
  for (const d of downloads) {
    if (d.state === 'completed') continue;
    const f = d.files.find((x) => x.itemId === itemId);
    if (f && f.progress < 1)
      return {
        blocked: !f.canWatch,
        note: f.canWatch ? 'Still downloading — it’ll stay ahead of you' : f.watchNote,
      };
  }
  return { blocked: false, note: null };
}
