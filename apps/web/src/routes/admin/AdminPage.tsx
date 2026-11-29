import * as Tabs from '@radix-ui/react-tabs';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import {
  AlertTriangle,
  Download,
  Film,
  HardDrive,
  EyeOff,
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
  QUALITY_OPTIONS,
  type AttentionItem,
  type ItemDetail,
  type Library,
  type ServerSettings,
  type SettingsResponse,
  type StreamStats,
} from '@opex/shared';
import { useMutation } from '@tanstack/react-query';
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
import { useDebounced, useDocumentTitle } from '@/lib/hooks';
import type { AdminTab } from '@/router';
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
  useSaveSettings,
  useScanLibrary,
  useScans,
  useSettings,
  useUpdateLibrary,
} from '@/queries/admin';
import { useLibraries } from '@/queries/items';
import { Artwork } from '@/components/media/Artwork';
import { HwPanel } from '@/components/HwPanel';
import { LibraryForm } from '@/components/LibraryForm';
import { Button, IconButton } from '@/components/ui/Button';
import { Select, SettingRow, Switch } from '@/components/ui/Controls';
import { Dialog } from '@/components/ui/Sheet';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/States';
import { toast } from '@/lib/toast';
import { FixMatchDialog } from '../detail/FixMatchDialog';
import { DownloadsPanel } from './DownloadsPanel';
import { StorageSection } from './StorageSection';
import { UsersPanel } from './UsersPanel';
import { SharingPanel } from './SharingPanel';
import { PlexImport } from '@/components/PlexImport';
import { FORM_WIDTH, PAGE_WIDTH, PageHeader, PageTabList } from '@/components/ui/PageTabs';
import { JobsOverview } from './JobsCard';
import { MissingSubtitlesPanel } from '@/components/subtitles/MissingSubtitlesPanel';

const TABS: { id: AdminTab; label: string }[] = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'libraries', label: 'Libraries' },
  { id: 'users', label: 'Users' },
  { id: 'sharing', label: 'Friends & sharing' },
  { id: 'attention', label: 'Needs attention' },
  { id: 'downloads', label: 'Downloads' },
  { id: 'settings', label: 'Settings' },
  { id: 'logs', label: 'Logs' },
];

export function AdminPage() {
  useDocumentTitle('Admin');
  const search = useSearch({ strict: false }) as { tab?: AdminTab };
  const navigate = useNavigate();
  const tab = search.tab ?? 'dashboard';
  return (
    <div className={cn(PAGE_WIDTH, 'pt-[calc(var(--safe-top)+1.25rem)] lg:pt-8')}>
      <PageHeader
        title="Admin"
        subtitle="Your opex server"
        actions={
          <a
            href="/api/admin/backup"
            download
            className="inline-flex h-9 items-center gap-2 rounded-pill border border-line-2 px-3.5 text-sm font-semibold hover:bg-bg-3"
          >
            <Download className="size-4" /> Backup
          </a>
        }
      />
      <Tabs.Root
        value={tab}
        onValueChange={(v) =>
          void navigate({ to: '/admin', search: { tab: v as AdminTab }, replace: true })
        }
      >
        <PageTabList label="Admin sections" tabs={TABS} />
        <Tabs.Content value="dashboard" className="outline-none">
          <Dashboard />
        </Tabs.Content>
        <Tabs.Content value="libraries" className="outline-none">
          <Libraries />
        </Tabs.Content>
        <Tabs.Content value="users" className="outline-none">
          <UsersPanel />
        </Tabs.Content>
        <Tabs.Content value="sharing" className="outline-none">
          <SharingPanel />
        </Tabs.Content>
        <Tabs.Content value="attention" className="outline-none">
          <Attention />
        </Tabs.Content>
        <Tabs.Content value="downloads" className="outline-none">
          <DownloadsPanel />
        </Tabs.Content>
        <Tabs.Content value="settings" className="outline-none">
          <ServerSettingsForm />
        </Tabs.Content>
        <Tabs.Content value="logs" className="outline-none">
          <Logs />
        </Tabs.Content>
      </Tabs.Root>
    </div>
  );
}

function Card({
  title,
  children,
  className,
  action,
}: {
  title: string;
  children: React.ReactNode;
  className?: string;
  action?: React.ReactNode;
}) {
  return (
    <section className={cn('rounded-lg border border-line-2 bg-bg-1 p-4', className)}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-fg-2">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <p className="tabular text-2xl font-bold">{value}</p>
      <p className="text-xs text-fg-2">{label}</p>
    </div>
  );
}

function Dashboard() {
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
    <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-3">
      <div className="flex min-w-0 flex-col gap-4 lg:col-span-2">
        <Card title={`Now playing (${data.streams.length})`}>
          {data.streams.length === 0 ? (
            <p className="py-6 text-center text-sm text-fg-2">Nobody is watching right now.</p>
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
        </Card>
        <Card
          title="Jobs"
          action={
            data.jobs.failed > 0 ? (
              <div className="flex gap-1.5">
                <Button
                  size="sm"
                  variant="ghost"
                  loading={
                    action.isPending && action.variables?.path === '/api/admin/jobs/retry-failed'
                  }
                  onClick={() =>
                    run('post', '/api/admin/jobs/retry-failed', 'Retrying', 'failed jobs')
                  }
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
              </div>
            ) : null
          }
        >
          <div className="mb-4 grid grid-cols-3 gap-4">
            <Stat label="Waiting" value={data.jobs.queued.toLocaleString()} />
            <Stat label="Running" value={data.jobs.running} />
            <Stat label="Failed" value={data.jobs.failed} />
          </div>
          <JobsOverview jobs={data.jobs} />
          <ScansSection scans={data.scans} />
        </Card>
      </div>
      <div className="flex flex-col gap-4">
        <Card title="Library">
          <div className="grid grid-cols-2 gap-4">
            <Stat label="Films" value={data.library.movies.toLocaleString()} />
            <Stat label="Shows" value={data.library.shows.toLocaleString()} />
            <Stat label="Episodes" value={data.library.episodes.toLocaleString()} />
            <Stat label="Files" value={data.library.files.toLocaleString()} />
          </div>
          {/* The same list as the Needs attention tab, so the two counts always agree. */}
          {attention.data?.length ? (
            <Link
              to="/admin"
              search={{ tab: 'attention' }}
              replace
              className="mt-3 block text-sm font-medium text-danger hover:underline"
            >
              {attention.data.length === 1
                ? '1 item needs attention'
                : `${attention.data.length} items need attention`}
            </Link>
          ) : null}
        </Card>
        <Card title="Cache">
          <div className="mb-2 h-2 overflow-hidden rounded-pill bg-bg-3">
            <div
              className="h-full bg-accent"
              style={{
                width: `${Math.min(100, (cacheUsed / Math.max(1, data.cache.limitBytes)) * 100)}%`,
              }}
            />
          </div>
          <p className="mb-3 text-sm">
            {formatBytes(cacheUsed)} of {formatBytes(data.cache.limitBytes)}
          </p>
          <dl className="grid grid-cols-2 gap-1 text-xs text-fg-2">
            <dt>Transcodes</dt>
            <dd className="text-right">{formatBytes(data.cache.transcodeBytes)}</dd>
            <dt>Artwork</dt>
            <dd className="text-right">{formatBytes(data.cache.artworkBytes)}</dd>
            <dt>Trickplay</dt>
            <dd className="text-right">{formatBytes(data.cache.trickplayBytes)}</dd>
            <dt>Subtitles</dt>
            <dd className="text-right">{formatBytes(data.cache.subtitleBytes)}</dd>
          </dl>
        </Card>
        <HardwareCard />
      </div>
      <p className="text-xs text-fg-2 lg:col-span-3">
        opex {data.version} · up {formatDuration(data.uptimeS)}
      </p>
    </div>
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
  if (!scans.length) return null;
  return (
    <div className="mt-4">
      <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-fg-2">Scans</p>
      <ul className="flex flex-col gap-3">
        {scans.map((s) => (
          <li key={s.libraryId} className="text-sm">
            <div className="flex justify-between">
              <span className="capitalize">{s.state}</span>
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

function Libraries() {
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
    <div className="flex flex-col gap-3">
      <div className="flex justify-end">
        <Button
          variant="primary"
          size="sm"
          icon={<Plus className="size-4" />}
          onClick={() => setAdding(true)}
        >
          Add library
        </Button>
      </div>
      {libs.isError ? <ErrorState error={libs.error} onRetry={() => void libs.refetch()} /> : null}
      {libs.isPending ? <Skeleton className="h-24" /> : null}
      {libs.data?.length === 0 ? (
        <EmptyState icon={<HardDrive />} title="No libraries">
          Add a folder of films or TV shows to get started.
        </EmptyState>
      ) : null}
      {libs.data?.map((l) => {
        const s = scans.data?.[l.id] ?? l.scan;
        const active = s && s.state !== 'idle' && s.state !== 'error';
        return (
          <div key={l.id} className="rounded-lg border border-line-2 bg-bg-1 p-4">
            <div className="flex flex-wrap items-center gap-3">
              {l.type === 'movies' ? (
                <Film className="size-5 text-fg-2" />
              ) : (
                <Tv className="size-5 text-fg-2" />
              )}
              <div className="min-w-0 flex-1">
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
          </div>
        );
      })}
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
      <section className="mt-8 rounded-lg border border-line-2 bg-bg-1 p-4" aria-labelledby="plex-import-heading">
        <h2 id="plex-import-heading" className="font-semibold">
          Import from Plex
        </h2>
        <p className="mt-1 mb-3 text-sm text-fg-2">Bring your watch history, where you left off, and your watchlist over from Plex. What you’ve watched in opex is never overwritten.</p>
        <PlexImport />
      </section>
    </div>
  );
}

const REASONS: Record<AttentionItem['reason'], string> = {
  unmatched: 'Unmatched',
  missing_file: 'Missing file',
  probe_failed: 'Couldn’t read file',
  low_confidence: 'Low-confidence match',
};

function useRunAdminAction() {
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

function Attention() {
  const q = useAttention();
  const { action, run } = useRunAdminAction();
  const dismissal = useAttentionDismissal();
  const check = useAttentionRefresh();
  const showIgnored = dismissal.count ? (
    <button
      type="button"
      className="font-medium text-accent-text hover:underline"
      onClick={() => dismissal.restore.mutate()}
      data-testid="attention-restore"
    >
      Show {dismissal.count} ignored
    </button>
  ) : null;
  const retry = (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
      <p className="min-w-0 flex-1 basis-60 text-sm text-fg-2">
        {check.checking
          ? 'Checking your libraries again: anything that’s been fixed drops off the list when the scan finishes.'
          : 'Refresh scans your libraries again and lists only what’s still wrong. Ignore hides one for good.'}{' '}
        {showIgnored}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="ghost"
          icon={<RotateCw className="size-4" />}
          loading={check.checking}
          onClick={check.refresh}
          data-testid="attention-refresh"
        >
          {check.checking ? 'Checking…' : 'Refresh'}
        </Button>
        <Button
          size="sm"
          loading={action.isPending}
          onClick={() => run('post', '/api/admin/matching/retry', 'Searching again for', 'titles')}
        >
          <RefreshCw className="size-4" /> Retry matching
        </Button>
      </div>
    </div>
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
  if (q.isPending) return <Skeleton className="h-48" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.length === 0)
    return (
      <EmptyState icon={<AlertTriangle />} title="All clear">
        Every item is matched and readable. {showIgnored}
      </EmptyState>
    );
  return (
    <>
      {retry}
      <ul className="flex flex-col divide-y divide-line-1 rounded-lg border border-line-2 bg-bg-1">
        {q.data.map((a) => (
          <li key={`${a.item.id}-${a.reason}`} className="flex items-center gap-3 p-3">
            <Artwork
              image={a.item.poster}
              alt=""
              aspect="poster"
              sizes="40px"
              width={160}
              widths={[160]}
              className="w-10 shrink-0"
            />
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{a.item.title}</p>
              <p className="text-xs [overflow-wrap:anywhere]">
                <span className="text-danger">{REASONS[a.reason]}</span>{' '}
                <span className="text-fg-2">· {a.detail}</span>
              </p>
              {a.path ? (
                <p className="truncate font-mono text-2xs text-fg-2" title={a.path}>
                  {a.path}
                </p>
              ) : null}
            </div>
            {/* A file that can't be read or is gone isn't fixed by choosing another match. */}
            {a.reason === 'unmatched' || a.reason === 'low_confidence' ? (
              <Button
                size="sm"
                loading={loadingId === a.item.id}
                onClick={() => void openFix(a.item.id)}
              >
                Fix match
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              icon={<EyeOff className="size-4" />}
              aria-label={`Ignore ${a.item.title}: stop listing it here`}
              loading={dismissal.dismiss.isPending && dismissal.dismiss.variables?.[0] === attentionKey(a)}
              onClick={() => dismissal.dismiss.mutate([attentionKey(a)])}
            >
              Ignore
            </Button>
          </li>
        ))}
      </ul>
      {fixing ? (
        <FixMatchDialog
          item={fixing}
          open
          onOpenChange={(o) => !o && (setFixing(null), void q.refetch())}
        />
      ) : null}
    </>
  );
}

function ServerSettingsForm() {
  const q = useSettings();
  if (q.isPending) return <Skeleton className="h-96" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <div className="pb-24">
      <SettingsEditor key={JSON.stringify(q.data)} initial={q.data} />
      <StorageSection />
    </div>
  );
}

function SettingsEditor({ initial }: { initial: SettingsResponse }) {
  const save = useSaveSettings();
  const [s, setS] = useState<ServerSettings>(() => stripResponse(initial));
  const [tmdbKey, setTmdbKey] = useState('');
  const emptyOs = { apiKey: '', username: initial.openSubtitlesUsername ?? '', password: '' };
  const [os, setOs] = useState(emptyOs);
  const osPatch = {
    ...(os.apiKey.trim() ? { openSubtitlesApiKey: os.apiKey.trim() } : {}),
    ...(os.username.trim() !== (initial.openSubtitlesUsername ?? '')
      ? { openSubtitlesUsername: os.username.trim() }
      : {}),
    ...(os.password ? { openSubtitlesPassword: os.password } : {}),
  };
  const dirty =
    JSON.stringify(s) !== JSON.stringify(stripResponse(initial)) ||
    tmdbKey.trim() !== '' ||
    Object.keys(osPatch).length > 0;
  const { action, run } = useRunAdminAction();
  const testOs = useMutation({
    mutationFn: () =>
      api.post<{ ok: true; remaining: number | null }>('/api/admin/opensubtitles/test'),
  });
  const [missingOpen, setMissingOpen] = useState(false);
  const set = <K extends keyof ServerSettings>(k: K, v: ServerSettings[K]) =>
    setS((p) => ({ ...p, [k]: v }));
  const num = (k: keyof ServerSettings, min: number, max: number) => ({
    type: 'number' as const,
    min,
    max,
    value: s[k] as number,
    className: 'field w-24 text-center',
    onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
      set(k, Math.max(min, Math.min(max, Number(e.target.value) || min)) as never),
  });
  const group = 'mb-6 divide-y divide-line-1 rounded-lg border border-line-2 bg-bg-1 px-4';
  const h = 'mb-2 text-sm font-semibold uppercase tracking-wide text-fg-2';
  return (
    <form
      className={FORM_WIDTH}
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(
          { ...s, ...(tmdbKey.trim() ? { tmdbApiKey: tmdbKey.trim() } : {}), ...osPatch },
          {
            onSuccess: () => {
              toast({ title: 'Settings saved', variant: 'success' });
              setTmdbKey('');
              setOs((o) => ({ ...o, apiKey: '', password: '' }));
            },
            onError: (err) =>
              toast({
                title: 'Couldn’t save settings',
                description: errorMessage(err),
                variant: 'error',
              }),
          },
        );
      }}
    >
      <h2 className={h}>Transcoding</h2>
      <div className={group}>
        <SettingRow
          title="Hardware acceleration"
          description="NVENC/NVDEC with automatic CPU fallback."
        >
          <Switch
            label="Hardware acceleration"
            checked={s.hardwareAcceleration}
            onCheckedChange={(v) => set('hardwareAcceleration', v)}
          />
        </SettingRow>
        <SettingRow title="Encoder preset" htmlFor="st-preset">
          <Select
            id="st-preset"
            value={s.encoderPreset}
            onChange={(e) =>
              set('encoderPreset', e.target.value as ServerSettings['encoderPreset'])
            }
            className="w-36"
          >
            <option value="fast">Fast</option>
            <option value="balanced">Balanced</option>
            <option value="quality">Quality</option>
          </Select>
        </SettingRow>
        <SettingRow title="Max simultaneous transcodes" htmlFor="st-max">
          <input id="st-max" {...num('maxTranscodes', 1, 16)} />
        </SettingRow>
        <SettingRow title="Tone mapping" htmlFor="st-tm">
          <Select
            id="st-tm"
            value={s.toneMapping}
            onChange={(e) => set('toneMapping', e.target.value as ServerSettings['toneMapping'])}
            className="w-36"
          >
            <option value="bt2390">BT.2390</option>
            <option value="hable">Hable</option>
            <option value="reinhard">Reinhard</option>
            <option value="mobius">Möbius</option>
          </Select>
        </SettingRow>
        <SettingRow title="Default remote quality" htmlFor="st-q">
          <Select
            id="st-q"
            value={s.defaultRemoteQuality}
            onChange={(e) =>
              set('defaultRemoteQuality', e.target.value as ServerSettings['defaultRemoteQuality'])
            }
            className="w-36"
          >
            {QUALITY_OPTIONS.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </Select>
        </SettingRow>
        <SettingRow
          title="Trickplay thumbnails"
          description="Scrubber previews, generated in the background."
        >
          <Switch
            label="Trickplay thumbnails"
            checked={s.trickplay}
            onCheckedChange={(v) => set('trickplay', v)}
          />
        </SettingRow>
        <SettingRow
          title="Find TV intros"
          description="“Skip intro” button: uses intro chapters, or matches the theme tune across a season’s episodes in the background."
        >
          <Switch
            label="Find TV intros"
            checked={s.introDetection}
            onCheckedChange={(v) => set('introDetection', v)}
          />
        </SettingRow>
        <SettingRow title="Trickplay interval (seconds)" htmlFor="st-ti">
          <input id="st-ti" {...num('trickplayIntervalS', 2, 60)} />
        </SettingRow>
        <SettingRow
          title="Background jobs at once"
          htmlFor="st-bj"
          description="Thumbnails, intros and credits each read whole files. More at once finishes sooner when your media is on several drives or an SSD; one drive gets busier."
        >
          <input id="st-bj" {...num('backgroundJobs', 1, 8)} />
        </SettingRow>
        <SettingRow title="Cache limit (GB)" htmlFor="st-cache">
          <input id="st-cache" {...num('cacheLimitGb', 1, 2000)} />
        </SettingRow>
      </div>

      <h2 className={h}>Library</h2>
      <div className={group}>
        <SettingRow title="Nightly scan time" htmlFor="st-scan">
          <input
            id="st-scan"
            type="time"
            className="field w-32"
            value={s.scanTime}
            onChange={(e) => set('scanTime', e.target.value)}
          />
        </SettingRow>
        <SettingRow title="Watch folders for changes">
          <Switch
            label="Watch folders"
            checked={s.watchFilesystem}
            onCheckedChange={(v) => set('watchFilesystem', v)}
          />
        </SettingRow>
        <SettingRow title="Mark watched at (%)" htmlFor="st-mw">
          <input id="st-mw" {...num('markWatchedPercent', 50, 100)} />
        </SettingRow>
        <SettingRow title="Metadata language" htmlFor="st-ml">
          <input
            id="st-ml"
            className="field w-28"
            value={s.metadataLanguage}
            onChange={(e) => set('metadataLanguage', e.target.value)}
          />
        </SettingRow>
        <SettingRow title="Metadata region" description="Used for certifications." htmlFor="st-mr">
          <input
            id="st-mr"
            className="field w-20 uppercase"
            maxLength={2}
            value={s.metadataRegion}
            onChange={(e) => set('metadataRegion', e.target.value.toUpperCase())}
          />
        </SettingRow>
        <SettingRow
          title="TMDB API key"
          description={
            initial.tmdbApiKeySet
              ? 'A key is set. Enter a new one to replace it.'
              : 'No key set: matching is off.'
          }
          htmlFor="st-tmdb"
        >
          <input
            id="st-tmdb"
            className="field w-56 font-mono text-xs"
            type="password"
            autoComplete="off"
            value={tmdbKey}
            onChange={(e) => setTmdbKey(e.target.value)}
            placeholder={initial.tmdbApiKeySet ? '••••••••' : ''}
          />
        </SettingRow>
      </div>

      <h2 className={h}>Subtitles (OpenSubtitles)</h2>
      <div className={group}>
        <SettingRow
          title="API key"
          description={
            initial.openSubtitlesApiKeySet
              ? 'A key is set. Enter a new one to replace it.'
              : 'Free from opensubtitles.com → API consumers.'
          }
          htmlFor="st-os-key"
        >
          <input
            id="st-os-key"
            className="field w-56 font-mono text-xs"
            type="password"
            autoComplete="off"
            value={os.apiKey}
            onChange={(e) => setOs({ ...os, apiKey: e.target.value })}
            placeholder={initial.openSubtitlesApiKeySet ? '••••••••' : ''}
          />
        </SettingRow>
        <SettingRow
          title="Account"
          description="Optional, raises the daily download limit (about 5 without an account, 20 with a free one)."
          htmlFor="st-os-user"
        >
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              id="st-os-user"
              className="field w-40"
              autoComplete="off"
              placeholder="Username"
              value={os.username}
              onChange={(e) => setOs({ ...os, username: e.target.value })}
            />
            <input
              aria-label="OpenSubtitles password"
              className="field w-40"
              type="password"
              autoComplete="new-password"
              placeholder={initial.openSubtitlesPasswordSet ? '••••••••' : 'Password'}
              value={os.password}
              onChange={(e) => setOs({ ...os, password: e.target.value })}
            />
          </div>
        </SettingRow>
        <SettingRow
          title="Languages"
          description="Two-letter codes, comma-separated (e.g. en or en,fr)."
          htmlFor="st-os-langs"
        >
          <input
            id="st-os-langs"
            className="field w-32"
            value={s.subtitleLanguages}
            onChange={(e) => set('subtitleLanguages', e.target.value)}
          />
        </SettingRow>
        <SettingRow title="Format" htmlFor="st-os-fmt">
          <Select
            id="st-os-fmt"
            value={s.subtitleFormat}
            onChange={(e) =>
              set('subtitleFormat', e.target.value as ServerSettings['subtitleFormat'])
            }
            className="w-36"
          >
            <option value="srt">SRT</option>
            <option value="webvtt">WebVTT</option>
          </Select>
        </SettingRow>
        <SettingRow title="Hearing impaired (SDH)" htmlFor="st-os-hi">
          <Select
            id="st-os-hi"
            value={s.subtitleHearingImpaired}
            onChange={(e) =>
              set(
                'subtitleHearingImpaired',
                e.target.value as ServerSettings['subtitleHearingImpaired'],
              )
            }
            className="w-36"
          >
            <option value="include">Allow</option>
            <option value="exclude">Avoid</option>
            <option value="only">Only SDH</option>
          </Select>
        </SettingRow>
        <SettingRow
          title="Download for new files"
          description="Fetch missing subtitles automatically when files are added."
        >
          <Switch
            label="Download subtitles for new files"
            checked={s.subtitleAutoDownload}
            onCheckedChange={(v) => set('subtitleAutoDownload', v)}
          />
        </SettingRow>
        <div className="flex flex-wrap items-center gap-2 py-3.5">
          <p className="mr-auto min-w-0 basis-64 flex-1 text-sm text-fg-2">
            Find missing lists what OpenSubtitles has so you pick; Download all takes the most
            downloaded of each.
            {dirty ? <span className="text-fg-1"> Save your changes first.</span> : null}
          </p>
          <Button
            size="sm"
            disabled={!initial.openSubtitlesApiKeySet}
            loading={testOs.isPending}
            onClick={() =>
              testOs.mutate(undefined, {
                onSuccess: (r) =>
                  toast({
                    title: 'OpenSubtitles works',
                    description:
                      r.remaining != null
                        ? `${r.remaining} downloads left today`
                        : 'Signed in without an account',
                    variant: 'success',
                  }),
                onError: (e) =>
                  toast({
                    title: 'OpenSubtitles failed',
                    description: errorMessage(e),
                    variant: 'error',
                  }),
              })
            }
          >
            Test
          </Button>
          <Button
            size="sm"
            disabled={!initial.openSubtitlesApiKeySet}
            loading={action.isPending}
            onClick={() =>
              run('post', '/api/admin/subtitles/download-missing', 'Queued', 'subtitle downloads')
            }
          >
            Download all missing
          </Button>
          <Button
            size="sm"
            variant="primary"
            data-testid="find-missing-subtitles"
            disabled={!initial.openSubtitlesApiKeySet}
            onClick={() => setMissingOpen(true)}
          >
            Find missing…
          </Button>
        </div>
        <MissingSubtitlesPanel open={missingOpen} onOpenChange={setMissingOpen} />
      </div>

      <h2 className={h}>Security</h2>
      <div className={group}>
        <SettingRow
          title="Trust Tailscale identity headers"
          description="Passwordless sign-in via tailscale serve (Tailscale-User-Login). Off by default."
        >
          <Switch
            label="Trust Tailscale headers"
            checked={s.trustTailscaleHeaders}
            onCheckedChange={(v) => set('trustTailscaleHeaders', v)}
          />
        </SettingRow>
      </div>

      <div
        className="glass fixed inset-x-0 bottom-[calc(var(--tabbar-h)+var(--safe-bottom)+0.75rem)] z-30 mx-auto flex max-w-md items-center justify-between gap-3 rounded-pill border border-line-2 bg-glass-strong px-4 py-2 lg:bottom-6"
        hidden={!dirty}
      >
        <span className="text-sm">Unsaved changes</span>
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => (setS(stripResponse(initial)), setTmdbKey(''), setOs(emptyOs))}
          >
            Reset
          </Button>
          <Button size="sm" type="submit" variant="primary" loading={save.isPending}>
            Save
          </Button>
        </div>
      </div>
    </form>
  );
}

function stripResponse(r: SettingsResponse): ServerSettings {
  const {
    tmdbApiKeySet: _t,
    openSubtitlesApiKeySet: _k,
    openSubtitlesUsername: _u,
    openSubtitlesPasswordSet: _p,
    ...rest
  } = r;
  return rest;
}

function Logs() {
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
