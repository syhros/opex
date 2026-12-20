/** The admin panels shown in Settings' server sections: overview, libraries, needs attention and logs. */
import { Link } from '@tanstack/react-router';
import {
  ArrowLeft,
  CircleCheck,
  Eye,
  Film,
  HardDrive,
  EyeOff,
  FileQuestion,
  Pencil,
  Plus,
  RefreshCw,
  RotateCw,
  ScanLine,
  Trash2,
  Tv,
  X,
} from 'lucide-react';
import {
  type AttentionItem,
  type ItemDetail,
  type Library,
  type StreamStats,
} from '@opex/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import {
  formatBitrate,
  formatBytes,
  formatClock,
  formatDuration,
  formatRelative,
} from '@/lib/format';
import { useDebounced } from '@/lib/hooks';
import {
  useAdminAction,
  attentionKey,
  useAttention,
  useAttentionDismissal,
  useAttentionRefresh,
  useBenchmark,
  useCreateLibrary,
  useDashboard,
  useDeleteLibrary,
  useHwInfo,
  useKillStream,
  useLogs,
  useApplySubtitleFix,
  useReprobe,
  useRecheckFile,
  useScanLibrary,
  useScans,
  useUpdateLibrary,
} from '@/queries/admin';
import { useLibraries } from '@/queries/items';
import { Artwork } from '@/components/media/Artwork';
import { HwPanel } from '@/components/HwPanel';
import { LibraryForm } from '@/components/LibraryForm';
import { Button, IconButton } from '@/components/ui/Button';
import { Select, Switch } from '@/components/ui/Controls';
import { SettingsSection } from '@/components/ui/Settings';
import { Dialog } from '@/components/ui/Sheet';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/States';
import { toast } from '@/lib/toast';
import { FixMatchDialog } from '../detail/FixMatchDialog';
import { ImportHistory } from '@/components/ImportHistory';
import { JobsOverview } from './JobsCard';

function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <p className="tabular text-2xl font-bold">{value}</p>
      <p className="text-xs text-fg-2">{label}</p>
    </div>
  );
}

export function Dashboard() {
  const d = useDashboard();
  const kill = useKillStream();
  const attention = useAttention();
  const { action, run } = useRunAdminAction();
  if (d.isPending) return <Skeleton className="h-96" />;
  if (d.isError) return <ErrorState error={d.error} onRetry={() => void d.refetch()} />;
  const data = d.data;
  const cacheUsed =
    data.cache.transcodeBytes +
    data.cache.artworkBytes +
    data.cache.trickplayBytes +
    data.cache.subtitleBytes;
  return (
    <>
      <SettingsSection
        title="Now playing"
        description="Who’s watching, on what, and whether opex is converting the video for them."
        bare
      >
        {data.streams.length === 0 ? (
          <p className="rounded-lg border border-line-2 bg-bg-1 px-4 py-6 text-center text-sm text-fg-2">
            Nobody is watching right now.
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {data.streams.map((s) => (
              <StreamRow
                key={s.sessionId}
                s={s}
                onKill={() =>
                  kill.mutate(s.sessionId, {
                    onSuccess: () => toast({ title: 'Stream stopped' }),
                    onError: (e) =>
                      toast({
                        title: 'Couldn’t stop the stream',
                        description: errorMessage(e),
                        variant: 'error',
                      }),
                  })
                }
              />
            ))}
          </ul>
        )}
      </SettingsSection>

      <SettingsSection
        title="Library"
        description="What opex has found in your libraries."
        action={
          // The same list as Needs attention, so the two counts always agree.
          attention.data?.length ? (
            <Link
              to="/settings"
              search={{ section: 'attention' }}
              className="text-sm font-medium text-danger hover:underline"
            >
              {attention.data.length === 1
                ? '1 item needs attention'
                : `${attention.data.length} items need attention`}
            </Link>
          ) : null
        }
      >
        <div className="grid grid-cols-2 gap-4 py-4 md:grid-cols-4">
          <Stat label="Films" value={data.library.movies.toLocaleString()} />
          <Stat label="Shows" value={data.library.shows.toLocaleString()} />
          <Stat label="Episodes" value={data.library.episodes.toLocaleString()} />
          <Stat label="Files" value={data.library.files.toLocaleString()} />
        </div>
      </SettingsSection>

      <SettingsSection
        title="Jobs"
        description="Work after a scan: reading files, matching, thumbnails, intros and subtitles."
        action={
          data.jobs.failed > 0 ? (
            <>
              <Button
                size="sm"
                loading={action.isPending && action.variables?.path === '/api/admin/jobs/retry-failed'}
                onClick={() => run('post', '/api/admin/jobs/retry-failed', 'Retrying', 'failed jobs')}
              >
                Retry failed
              </Button>
              <Button
                size="sm"
                variant="ghost"
                loading={action.isPending && action.variables?.path === '/api/admin/jobs/failed'}
                onClick={() => run('del', '/api/admin/jobs/failed', 'Cleared', 'failed jobs')}
              >
                Clear
              </Button>
            </>
          ) : null
        }
      >
        <div className="grid grid-cols-3 gap-4 py-4">
          <Stat label="Waiting" value={data.jobs.queued.toLocaleString()} />
          <Stat label="Running" value={data.jobs.running} />
          <Stat label="Failed" value={data.jobs.failed} />
        </div>
        <div className="py-4">
          <JobsOverview jobs={data.jobs} />
          <ScansSection scans={data.scans} />
        </div>
      </SettingsSection>

      <SettingsSection title="Cache" description="Streams, artwork, thumbnails and subtitles opex has saved. All of it can be rebuilt.">
        <div className="py-4">
          <div className="mb-2 h-2 overflow-hidden rounded-pill bg-bg-3">
            <div
              className="h-full bg-accent"
              style={{
                width: `${Math.min(100, (cacheUsed / Math.max(1, data.cache.limitBytes)) * 100)}%`,
              }}
            />
          </div>
          <p className="text-sm">
            {formatBytes(cacheUsed)} of {formatBytes(data.cache.limitBytes)}
          </p>
        </div>
        <dl className="grid grid-cols-2 gap-4 py-4 md:grid-cols-4">
          {(
            [
              ['Transcodes', data.cache.transcodeBytes],
              ['Artwork', data.cache.artworkBytes],
              ['Trickplay', data.cache.trickplayBytes],
              ['Subtitles', data.cache.subtitleBytes],
            ] as const
          ).map(([label, bytes]) => (
            <div key={label}>
              <dd className="tabular text-base font-semibold">{formatBytes(bytes)}</dd>
              <dt className="text-xs text-fg-2">{label}</dt>
            </div>
          ))}
        </dl>
      </SettingsSection>

      <SettingsSection title="Hardware" description="The graphics card opex converts video with, and what it can encode and decode." bare>
        <HardwareCard />
      </SettingsSection>

      <p className="pt-2 text-xs text-fg-2">
        opex {data.version} · up {formatDuration(data.uptimeS)}
      </p>
    </>
  );
}

/** "Chrome on Windows", "opex app on Windows", "Safari on iPhone" from a user agent. */
export function deviceLabel(ua: string): string {
  const os = /iPhone/.test(ua)
    ? 'iPhone'
    : /iPad/.test(ua)
      ? 'iPad'
      : /Android/.test(ua)
        ? 'Android'
        : /Windows/.test(ua)
          ? 'Windows'
          : /Mac OS X|Macintosh/.test(ua)
            ? 'Mac'
            : /CrOS/.test(ua)
              ? 'ChromeOS'
              : /Linux/.test(ua)
                ? 'Linux'
                : null;
  const app =
    /opex/i.test(ua) && /Electron/.test(ua)
      ? 'opex app'
      : /Edg\//.test(ua)
        ? 'Edge'
        : /OPR\//.test(ua)
          ? 'Opera'
          : /Firefox\//.test(ua)
            ? 'Firefox'
            : /Chrome\//.test(ua)
              ? 'Chrome'
              : /Safari\//.test(ua)
                ? 'Safari'
                : null;
  if (!app && !os) return ua.length > 40 ? `${ua.slice(0, 40)}…` : ua;
  return [app ?? 'Browser', os].filter(Boolean).join(' on ');
}

function StreamRow({ s, onKill }: { s: StreamStats; onKill: () => void }) {
  const title =
    s.item.kind === 'episode' ? `${s.item.showTitle ?? ''} · ${s.item.title}` : s.item.title;
  return (
    <li className="flex gap-3 rounded-md bg-bg-2 p-3">
      <Artwork
        image={s.item.poster ?? s.item.still}
        alt=""
        aspect="poster"
        sizes="48px"
        width={160}
        widths={[160]}
        className="w-12 shrink-0"
      />
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{title}</p>
        <p className="text-xs text-fg-2">
          {s.username} · <span title={s.client}>{deviceLabel(s.client)}</span> · {s.state} ·{' '}
          {formatClock(s.positionS)}
        </p>
        <p className="mt-1 text-sm">
          <span
            className={cn(
              'mr-2 rounded-xs px-1.5 py-0.5 text-2xs font-bold uppercase',
              s.mode === 'direct'
                ? 'bg-success/15 text-success'
                : s.mode === 'remux'
                  ? 'bg-info/15 text-info'
                  : 'bg-accent-soft text-accent-text',
            )}
          >
            {s.mode}
          </span>
          {s.summary}
        </p>
        {s.reasons.length ? (
          <p className="mt-1 text-xs text-fg-2">{s.reasons.map((r) => r.message).join(' · ')}</p>
        ) : null}
        <p className="mt-1 text-xs text-fg-2">
          {s.sourceVideo} → {s.targetVideo} · {s.sourceAudio} → {s.targetAudio} · {s.resolution} ·{' '}
          {formatBitrate(s.bitrate)} ·{' '}
          {s.targetVideo === 'Copy' || s.mode !== 'transcode'
            ? 'no video encoding'
            : s.hw
              ? 'GPU encoding'
              : 'CPU encoding'}
          {s.hwFallback ? ` (fallback: ${s.hwFallback})` : ''}
          {s.speed ? ` · ${s.speed.toFixed(1)}×` : ''}
        </p>
      </div>
      <IconButton label={`Stop ${title}`} size="sm" variant="secondary" onClick={onKill}>
        <X className="size-4" />
      </IconButton>
    </li>
  );
}

/** Library scans in progress, shown under Jobs. */
function ScansSection({
  scans,
}: {
  scans: {
    libraryId: number;
    state: string;
    filesSeen: number;
    filesTotal: number | null;
    progress: number | null;
  }[];
}) {
  const libs = useLibraries(true, { local: true });
  // Only scans that are doing something: idle ones were listed as "Idle 0", with no library name.
  const busy = scans.filter((s) => s.state !== 'idle');
  if (!busy.length) return null;
  const nameOf = (id: number) => libs.data?.find((l) => l.id === id)?.name ?? 'Library';
  return (
    <div className="mt-4">
      <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-fg-2">Scans</p>
      <ul className="flex flex-col gap-3">
        {busy.map((s) => (
          <li key={s.libraryId} className="text-sm">
            <div className="flex justify-between gap-3">
              <span>
                {nameOf(s.libraryId)} <span className="text-fg-2">· {s.state}</span>
              </span>
              <span className="tabular text-fg-2">
                {s.filesSeen}
                {s.filesTotal ? ` / ${s.filesTotal}` : ''}
              </span>
            </div>
            <div className="mt-1 h-1 overflow-hidden rounded-pill bg-bg-3">
              <div
                className="h-full bg-accent"
                style={{ width: `${Math.round((s.progress ?? 0) * 100)}%` }}
              />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function HardwareCard() {
  const hw = useHwInfo('/api/admin/hw');
  const bench = useBenchmark('/api/admin/hw/benchmark');
  return (
    <div>
      <HwPanel
        hw={hw.data}
        loading={hw.isPending}
        error={hw.error}
        onRetry={() => void hw.refetch()}
        benchmark={bench.data}
        onBenchmark={() => bench.mutate()}
        benchmarking={bench.isPending}
        benchmarkError={bench.error}
      />
    </div>
  );
}

export function Libraries() {
  const libs = useLibraries();
  const scans = useScans();
  const scan = useScanLibrary();
  const create = useCreateLibrary();
  const updateLib = useUpdateLibrary();
  const del = useDeleteLibrary();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Library | null>(null);
  const [deleting, setDeleting] = useState<Library | null>(null);

  return (
    <SettingsSection
      title="Libraries"
      description="The folders of films and TV shows opex scans. Your media files are never changed."
      action={
        <Button variant="primary" size="sm" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
          Add library
        </Button>
      }
      bare
    >
      {libs.isError ? <ErrorState error={libs.error} onRetry={() => void libs.refetch()} /> : null}
      {libs.isPending ? <Skeleton className="h-24" /> : null}
      {libs.data?.length === 0 ? (
        <EmptyState icon={<HardDrive />} title="No libraries">
          Add a folder of films or TV shows to get started.
        </EmptyState>
      ) : null}
      {libs.data?.length ? (
        <ul className="divide-y divide-line-1 rounded-lg border border-line-2 bg-bg-1">
      {libs.data.map((l) => {
        const s = scans.data?.[l.id] ?? l.scan;
        const active = s && s.state !== 'idle' && s.state !== 'error';
        return (
          <li key={l.id} className="p-4">
            <div className="flex flex-wrap items-center gap-3">
              {l.type === 'movies' ? (
                <Film className="size-5 text-fg-2" />
              ) : (
                <Tv className="size-5 text-fg-2" />
              )}
              {/* basis: on a phone the buttons wrap under the name instead of crushing it */}
              <div className="min-w-0 flex-1 basis-48">
                <p className="font-semibold">{l.name}</p>
                <p className="truncate font-mono text-xs text-fg-2">{l.paths.join(' · ')}</p>
                <p className="text-xs text-fg-2">
                  {l.itemCount.toLocaleString()} items ·{' '}
                  {l.lastScannedAt ? `scanned ${formatRelative(l.lastScannedAt)}` : 'never scanned'}
                </p>
              </div>
              <div className="flex gap-1.5">
                <Button
                  size="sm"
                  icon={<ScanLine className="size-4" />}
                  disabled={!!active}
                  onClick={() => scan.mutate({ id: l.id, mode: 'incremental' })}
                >
                  Scan
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<RefreshCw className="size-4" />}
                  disabled={!!active}
                  onClick={() => scan.mutate({ id: l.id, mode: 'full' })}
                >
                  Full scan
                </Button>
                <IconButton label={`Edit ${l.name}`} size="sm" onClick={() => setEditing(l)}>
                  <Pencil className="size-4" />
                </IconButton>
                <IconButton label={`Delete ${l.name}`} size="sm" onClick={() => setDeleting(l)}>
                  <Trash2 className="size-4" />
                </IconButton>
              </div>
            </div>
            {s && s.state !== 'idle' ? (
              <div className="mt-3" aria-live="polite">
                <div className="flex justify-between text-xs text-fg-2">
                  <span className="capitalize">
                    {s.state} ({s.mode})
                  </span>
                  <span className="tabular">
                    {s.filesSeen}
                    {s.filesTotal ? ` / ${s.filesTotal}` : ''} files
                  </span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-pill bg-bg-3">
                  <div
                    className={cn(
                      'h-full bg-accent transition-[width]',
                      s.progress == null && 'w-1/3 animate-pulse',
                    )}
                    style={
                      s.progress != null ? { width: `${Math.round(s.progress * 100)}%` } : undefined
                    }
                  />
                </div>
                {s.message ? (
                  <p
                    className={cn(
                      'mt-1 text-xs',
                      s.state === 'error' ? 'text-danger' : 'text-fg-2',
                    )}
                  >
                    {s.message}
                  </p>
                ) : null}
              </div>
            ) : null}
          </li>
        );
      })}
        </ul>
      ) : null}
      <Dialog open={adding} onOpenChange={setAdding} title="Add library">
        <LibraryForm
          onSubmit={(input) =>
            create.mutate(input, {
              onSuccess: () => {
                setAdding(false);
                toast({ title: 'Library added', description: 'The first scan starts shortly.' });
              },
            })
          }
          submitting={create.isPending}
          error={create.error}
          onCancel={() => setAdding(false)}
        />
      </Dialog>
      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)} title="Edit library">
        {editing ? (
          <LibraryForm
            initial={editing}
            submitLabel="Save"
            onSubmit={(input) =>
              updateLib.mutate({ id: editing.id, ...input }, { onSuccess: () => setEditing(null) })
            }
            submitting={updateLib.isPending}
            error={updateLib.error}
            onCancel={() => setEditing(null)}
          />
        ) : null}
      </Dialog>
      <Dialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Remove ${deleting?.name ?? 'library'}?`}
        description="opex forgets these items and their watch history. Your media files are never touched."
        footer={
          <div className="flex justify-end gap-2">
            <Button onClick={() => setDeleting(null)}>Cancel</Button>
            <Button
              variant="danger"
              loading={del.isPending}
              onClick={() =>
                deleting && del.mutate(deleting.id, { onSuccess: () => setDeleting(null) })
              }
            >
              Remove
            </Button>
          </div>
        }
      >
        <span />
      </Dialog>
    </SettingsSection>
  );
}

/** Settings → Library & storage: bring watch history over from another app. */
export function ImportHistorySection() {
  return (
    <SettingsSection
      title="Import watch history"
      description="What you’ve watched and where you left off, from Plex, Jellyfin, Emby, Kodi or a file. Nothing is marked unwatched, and what you’ve watched in opex is never overwritten."
    >
      <div className="py-4">
        <ImportHistory />
      </div>
    </SettingsSection>
  );
}

const REASONS: Record<AttentionItem['reason'], string> = {
  unmatched: 'Unmatched',
  missing_file: 'Missing file',
  probe_failed: 'Couldn’t read file',
  damaged_file: 'Looks damaged',
  low_confidence: 'Low-confidence match',
  unparsed: 'Name not recognised',
  subtitle_drift: 'Subtitles out of time',
  subtitle_mismatch: 'Subtitles for another video?',
  subtitle_partial: 'Subtitles stop early',
};

/** Red for a file that can't be played; amber for everything that's advice (a match to check, subtitles). */
const SEVERE = new Set<AttentionItem['reason']>(['missing_file', 'probe_failed', 'damaged_file']);
const reasonColour = (r: AttentionItem['reason']) => (SEVERE.has(r) ? 'text-danger' : 'text-warning');

const fileName = (p: string | null) => (p ? (p.split(/[\\/]/).pop() ?? p) : 'Unknown file');

export function useRunAdminAction() {
  const action = useAdminAction();
  const run = (
    method: 'post' | 'del',
    path: Parameters<typeof action.mutate>[0]['path'],
    verb: string,
    noun: string,
  ) =>
    action.mutate(
      { method, path },
      {
        onSuccess: (r) => toast({ title: `${verb} ${r.count} ${noun}` }),
        onError: (e) =>
          toast({ title: 'That didn’t work', description: errorMessage(e), variant: 'error' }),
      },
    );
  return { action, run };
}

/** Rows shown per reason before "Show all": a library-wide problem can list hundreds. */
const GROUP_PREVIEW = 20;

function AttentionRow({ a, children }: { a: AttentionItem; children: React.ReactNode }) {
  return (
    // Wraps on a phone: the buttons go under the text instead of squeezing it to a word a line.
    <li className="flex flex-wrap items-center gap-3 p-3" data-testid="attention-row" data-reason={a.reason}>
      {a.item ? (
        <Artwork image={a.item.poster} alt="" aspect="poster" sizes="40px" width={160} widths={[160]} className="w-10 shrink-0" />
      ) : (
        <span className="grid aspect-[2/3] w-10 shrink-0 place-items-center rounded-md bg-bg-3 text-fg-2" aria-hidden>
          <FileQuestion className="size-4" />
        </span>
      )}
      <div className="min-w-0 flex-1 basis-56">
        <p className="truncate font-medium">{a.item?.title ?? (a.path ? fileName(a.path) : REASONS[a.reason])}</p>
        <p className="text-xs [overflow-wrap:anywhere]">
          <span className={reasonColour(a.reason)}>{REASONS[a.reason]}</span> <span className="text-fg-2">· {a.detail}</span>
        </p>
        {a.path ? (
          <p className="truncate font-mono text-2xs text-fg-2" title={a.path}>
            {a.path}
          </p>
        ) : null}
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-2">{children}</div>
    </li>
  );
}

/** One reason's rows under a heading with its count; long groups show the first few until asked. */
function AttentionGroup({
  reason,
  rows,
  action,
  children,
}: {
  reason: AttentionItem['reason'];
  rows: AttentionItem[];
  action: React.ReactNode;
  children: (a: AttentionItem) => React.ReactNode;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, GROUP_PREVIEW);
  return (
    <section data-testid="attention-group" data-reason={reason}>
      <div className="mb-2 flex items-center gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <span className={cn('size-2 shrink-0 rounded-full', SEVERE.has(reason) ? 'bg-danger' : 'bg-warning')} aria-hidden />
          {REASONS[reason]} <span className="tabular font-normal text-fg-2">· {rows.length}</span>
        </h3>
        <div className="ml-auto">{action}</div>
      </div>
      <ul className="flex flex-col divide-y divide-line-1 rounded-lg border border-line-2 bg-bg-1">
        {shown.map((a) => (
          <AttentionRow key={attentionKey(a)} a={a}>
            {children(a)}
          </AttentionRow>
        ))}
      </ul>
      {rows.length > shown.length ? (
        <Button size="sm" variant="ghost" className="mt-1" onClick={() => setAll(true)}>
          Show all {rows.length}
        </Button>
      ) : null}
    </section>
  );
}

function groupByReason(list: AttentionItem[]): [AttentionItem['reason'], AttentionItem[]][] {
  const order = Object.keys(REASONS) as AttentionItem['reason'][];
  const groups = new Map<AttentionItem['reason'], AttentionItem[]>();
  for (const a of list) {
    const g = groups.get(a.reason);
    if (g) g.push(a);
    else groups.set(a.reason, [a]);
  }
  return order.filter((r) => groups.has(r)).map((r) => [r, groups.get(r)!]);
}

export function Attention() {
  const [showIgnored, setShowIgnored] = useState(false);
  return showIgnored ? <IgnoredAttention onBack={() => setShowIgnored(false)} /> : <OpenAttention onShowIgnored={() => setShowIgnored(true)} />;
}

function OpenAttention({ onShowIgnored }: { onShowIgnored: () => void }) {
  const q = useAttention();
  const dismissal = useAttentionDismissal();
  const check = useAttentionRefresh();
  const reprobe = useReprobe();
  const recheck = useRecheckFile();
  const applyFix = useApplySubtitleFix();
  const notes = (
    <>
      {check.checking
        ? 'Checking everything again. The list comes back with only what’s still wrong once that’s done.'
        : 'Retry reads failed files again, searches again for unmatched titles, rescans your libraries and removes files you’ve deleted. Ignore hides one for good.'}{' '}
      {dismissal.count ? (
        <button type="button" className="font-medium text-accent-text hover:underline" onClick={onShowIgnored} data-testid="attention-show-ignored">
          Show {dismissal.count} ignored
        </button>
      ) : null}
    </>
  );
  const actions = (
    <Button
      size="sm"
      loading={check.checking}
      icon={<RefreshCw className="size-4" />}
      onClick={check.refresh}
      data-testid="attention-refresh"
    >
      {check.checking ? 'Checking…' : 'Retry'}
    </Button>
  );
  const [fixing, setFixing] = useState<ItemDetail | null>(null);
  const [loadingId, setLoadingId] = useState<number | null>(null);
  const openFix = async (id: number) => {
    setLoadingId(id);
    try {
      setFixing(await api.get<ItemDetail>(`/api/items/${id}`));
    } catch (e) {
      toast({ title: 'Couldn’t load item', description: errorMessage(e), variant: 'error' });
    } finally {
      setLoadingId(null);
    }
  };
  if (check.checking)
    return (
      <SettingsSection title="To fix" description={notes} action={actions} bare>
        <EmptyState icon={<RotateCw className="animate-spin" />} title="Checking everything again">
          Anything that’s been fixed won’t come back.
        </EmptyState>
      </SettingsSection>
    );
  if (q.isPending) return <Skeleton className="h-48" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.length === 0)
    return (
      <SettingsSection title="To fix" description={notes} action={actions} bare>
        <EmptyState icon={<CircleCheck />} title="All clear">
          Every item is matched and readable.
        </EmptyState>
      </SettingsSection>
    );
  const ignore = (keys: string[]) => dismissal.dismiss.mutate(keys);
  return (
    <SettingsSection title="To fix" description={notes} action={actions} bare>
      <div className="flex flex-col gap-5">
        {groupByReason(q.data).map(([reason, rows]) => (
          <AttentionGroup
            key={reason}
            reason={reason}
            rows={rows}
            action={
              rows.length > 1 ? (
                <Button size="sm" variant="ghost" icon={<EyeOff className="size-4" />} onClick={() => ignore(rows.map(attentionKey))}>
                  Ignore all {rows.length}
                </Button>
              ) : null
            }
          >
            {(a) => (
              <>
                {/* A file that can't be read or is gone isn't fixed by choosing another match. */}
                {a.item && (a.reason === 'unmatched' || a.reason === 'low_confidence') ? (
                  <Button size="sm" loading={loadingId === a.item.id} onClick={() => void openFix(a.item!.id)}>
                    Fix match
                  </Button>
                ) : null}
                {a.reason === 'probe_failed' && a.fileId ? (
                  <Button
                    size="sm"
                    loading={reprobe.isPending && reprobe.variables === a.fileId}
                    onClick={() =>
                      reprobe.mutate(a.fileId!, {
                        onSuccess: () => toast({ title: 'Reading the file again', description: 'It drops off the list if it works.' }),
                        onError: (e) => toast({ title: 'That didn’t work', description: errorMessage(e), variant: 'error' }),
                      })
                    }
                  >
                    Try again
                  </Button>
                ) : null}
                {a.reason === 'damaged_file' && a.fileId ? (
                  <Button
                    size="sm"
                    loading={recheck.isPending && recheck.variables === a.fileId}
                    onClick={() =>
                      recheck.mutate(a.fileId!, {
                        onSuccess: () => toast({ title: 'Checking the file again', description: 'It drops off the list if it’s fine now.' }),
                        onError: (e) => toast({ title: 'That didn’t work', description: errorMessage(e), variant: 'error' }),
                      })
                    }
                  >
                    Check again
                  </Button>
                ) : null}
                {a.reason === 'subtitle_drift' && a.fileId && a.subKey ? (
                  <Button
                    size="sm"
                    loading={applyFix.isPending && applyFix.variables?.subKey === a.subKey && applyFix.variables.fileId === a.fileId}
                    onClick={() =>
                      applyFix.mutate(
                        { fileId: a.fileId!, subKey: a.subKey! },
                        {
                          onSuccess: () => toast({ title: 'Subtitle timing fixed', description: 'It plays in time for everyone now.' }),
                          onError: (e) => toast({ title: 'That didn’t work', description: errorMessage(e), variant: 'error' }),
                        },
                      )
                    }
                  >
                    Apply
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<EyeOff className="size-4" />}
                  aria-label={`Ignore ${a.item?.title ?? fileName(a.path)}: stop listing it here`}
                  loading={dismissal.dismiss.isPending && dismissal.dismiss.variables?.length === 1 && dismissal.dismiss.variables[0] === attentionKey(a)}
                  onClick={() => ignore([attentionKey(a)])}
                >
                  Ignore
                </Button>
              </>
            )}
          </AttentionGroup>
        ))}
      </div>
      {fixing ? <FixMatchDialog item={fixing} open onOpenChange={(o) => !o && (setFixing(null), void q.refetch())} /> : null}
    </SettingsSection>
  );
}

/** The issues the admin ignored, each of which can go back on the list. */
function IgnoredAttention({ onBack }: { onBack: () => void }) {
  const q = useAttention(true);
  const dismissal = useAttentionDismissal();
  const unignore = (keys?: string[]) =>
    dismissal.restore.mutate(keys, {
      onError: (e) => toast({ title: 'That didn’t work', description: errorMessage(e), variant: 'error' }),
    });
  const actions = (
    <>
      <Button size="sm" variant="ghost" icon={<ArrowLeft className="size-4" />} onClick={onBack} data-testid="attention-back">
        Back to the list
      </Button>
      {q.data?.length ? (
        <Button size="sm" loading={dismissal.restore.isPending && !dismissal.restore.variables} onClick={() => unignore()} data-testid="attention-restore">
          <Eye className="size-4" /> List all again
        </Button>
      ) : null}
    </>
  );
  const notes = 'Issues you chose to ignore. List one again and it’s back under To fix.';
  if (q.isPending) return <Skeleton className="h-48" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.length === 0)
    return (
      <SettingsSection title="Ignored" description={notes} action={actions} bare>
        <EmptyState icon={<EyeOff />} title="Nothing ignored">
          Anything you ignore shows up here.
        </EmptyState>
      </SettingsSection>
    );
  return (
    <SettingsSection title="Ignored" description={notes} action={actions} bare>
      <div className="flex flex-col gap-5">
        {groupByReason(q.data).map(([reason, rows]) => (
          <AttentionGroup key={reason} reason={reason} rows={rows} action={null}>
            {(a) => (
              <Button
                size="sm"
                variant="ghost"
                icon={<Eye className="size-4" />}
                aria-label={`List ${a.item?.title ?? fileName(a.path)} again`}
                loading={dismissal.restore.isPending && dismissal.restore.variables?.[0] === attentionKey(a)}
                onClick={() => unignore([attentionKey(a)])}
                data-testid="attention-unignore"
              >
                List again
              </Button>
            )}
          </AttentionGroup>
        ))}
      </div>
    </SettingsSection>
  );
}

export function Logs() {
  const [level, setLevel] = useState('info');
  const [text, setText] = useState('');
  const q = useDebounced(text.trim(), 300);
  const logs = useLogs(level, q);
  const [follow, setFollow] = useState(true);
  const box = useRef<HTMLDivElement>(null);
  // Oldest at the top, newest at the bottom, like a terminal (the server sends newest first).
  const lines = useMemo(() => [...(logs.data ?? [])].reverse(), [logs.data]);
  useEffect(() => {
    // Follow scrolls the log box itself to the newest line, not the whole page.
    if (follow && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lines, follow]);
  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-2">
        <Select
          aria-label="Minimum level"
          value={level}
          onChange={(e) => setLevel(e.target.value)}
          className="h-10 w-32 text-sm"
        >
          {['trace', 'debug', 'info', 'warn', 'error'].map((l) => (
            <option key={l} value={l}>
              {l}
            </option>
          ))}
        </Select>
        <input
          className="field h-10 max-w-sm flex-1 text-sm"
          type="search"
          placeholder="Filter messages"
          aria-label="Filter log messages"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <label className="flex items-center gap-2 text-sm text-fg-1">
          <Switch label="Follow" checked={follow} onCheckedChange={setFollow} /> Follow
        </label>
      </div>
      {logs.isError ? (
        <ErrorState error={logs.error} onRetry={() => void logs.refetch()} compact />
      ) : null}
      <div
        ref={box}
        className="max-h-[65vh] overflow-auto rounded-lg border border-line-2 bg-bg-1 p-3 font-mono text-xs"
        role="log"
        aria-live="off"
      >
        {logs.isPending ? <Skeleton className="h-40" /> : null}
        {lines.map((l, i) => (
          <div key={`${l.time}-${i}`} className="flex gap-3 py-0.5">
            <span className="shrink-0 text-fg-3">{new Date(l.time).toLocaleTimeString()}</span>
            <span
              className={cn(
                'w-10 shrink-0 uppercase',
                l.level === 'error' || l.level === 'fatal'
                  ? 'text-danger'
                  : l.level === 'warn'
                    ? 'text-accent-text'
                    : 'text-fg-2',
              )}
            >
              {l.level}
            </span>
            <span className="min-w-0 break-words whitespace-pre-wrap text-fg-0">
              {l.msg}
              {l.context ? <span className="text-fg-2"> {JSON.stringify(l.context)}</span> : null}
            </span>
          </div>
        ))}
        {logs.data?.length === 0 ? <p className="text-fg-2">No log entries.</p> : null}
      </div>
    </div>
  );
}
