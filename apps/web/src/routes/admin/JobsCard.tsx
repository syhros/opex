/** Admin → Dashboard → Jobs: what the background queue is doing, by kind of work. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Clock, ListOrdered, Pause, Play, XCircle } from 'lucide-react';
import { useState } from 'react';
import type { DashboardResponse, JobInfo, JobTypeSummary } from '@opex/shared';
import { api, asArray } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatDuration, formatRelative } from '@/lib/format';
import { Button } from '@/components/ui/Button';
import { Dialog, Sheet } from '@/components/ui/Sheet';
import { qk } from '@/lib/queryKeys';
import { toast } from '@/lib/toast';
import { Skeleton } from '@/components/ui/States';

type Jobs = DashboardResponse['jobs'];

function clock(iso: string): string {
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  return d.toLocaleString(undefined, sameDay ? { hour: '2-digit', minute: '2-digit' } : { weekday: 'short', hour: '2-digit', minute: '2-digit' });
}

/** "About 6h left" from how long one job took lately. */
export function timeLeft(t: Pick<JobTypeSummary, 'queued' | 'running' | 'concurrency' | 'avgS'>): string | null {
  if (!t.avgS || t.queued + t.running === 0) return null;
  const s = (t.avgS * (t.queued + t.running)) / Math.max(1, t.concurrency);
  return s < 60 ? 'under a minute left' : `about ${formatDuration(s)} left`;
}

/** One line on what this kind of work is doing now. */
export function jobTypeStatus(t: JobTypeSummary): { text: string; tone: 'running' | 'paused' | 'waiting' | 'failed' | 'idle' } {
  if (t.paused === 'watching') return { text: 'Paused while someone is watching', tone: 'paused' };
  if (t.paused === 'scheduled' && t.nextRunAt) return { text: `Waiting until ${clock(t.nextRunAt)}`, tone: 'waiting' };
  if (t.running) {
    const left = timeLeft(t);
    return { text: [`Running ${t.concurrency === 1 ? 'one at a time' : `${t.concurrency} at a time`}`, left].filter(Boolean).join(' · '), tone: 'running' };
  }
  if (t.queued) return { text: 'Starting soon', tone: 'waiting' };
  if (t.failed) return { text: 'Some failed', tone: 'failed' };
  return { text: 'Idle', tone: 'idle' };
}

const toneDot = { running: 'bg-accent', paused: 'bg-warning', waiting: 'bg-fg-3', failed: 'bg-danger', idle: 'bg-fg-3' } as const;

/** Pause / resume the whole queue, and cancel everything waiting or running. */
function QueueControls({ jobs }: { jobs: Jobs }) {
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const refresh = () => void qc.invalidateQueries({ queryKey: qk.dashboard });
  const pause = useMutation({ mutationFn: () => api.post('/api/admin/jobs/pause'), onSuccess: refresh });
  const resume = useMutation({ mutationFn: () => api.post('/api/admin/jobs/resume'), onSuccess: refresh });
  const cancel = useMutation({
    mutationFn: () => api.post<{ queued: number; running: number }>('/api/admin/jobs/cancel-all'),
    onSuccess: (r) => {
      setConfirm(false);
      refresh();
      toast({ title: 'Jobs cancelled', description: `${r.queued.toLocaleString()} waiting removed, ${r.running} stopped.` });
    },
  });
  const busy = jobs.queued + jobs.running > 0;
  return (
    <>
      {jobs.paused ? (
        <div className="flex items-center gap-3 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm" data-testid="jobs-paused">
          <Pause className="size-4 shrink-0 text-warning" />
          <span className="flex-1">Background jobs are paused. Nothing new starts until you resume.</span>
          <Button size="sm" icon={<Play className="size-4" />} loading={resume.isPending} onClick={() => resume.mutate()}>
            Resume
          </Button>
        </div>
      ) : null}
      {busy || jobs.paused ? (
        <div className="flex flex-wrap gap-2">
          {!jobs.paused ? (
            <Button size="sm" icon={<Pause className="size-4" />} loading={pause.isPending} onClick={() => pause.mutate()} data-testid="jobs-pause">
              Pause all
            </Button>
          ) : null}
          {busy ? (
            <Button size="sm" variant="ghost" icon={<XCircle className="size-4" />} onClick={() => setConfirm(true)} data-testid="jobs-cancel-all">
              Cancel all
            </Button>
          ) : null}
        </div>
      ) : null}
      <Dialog
        open={confirm}
        onOpenChange={setConfirm}
        title="Cancel all background jobs?"
        description={`${jobs.queued.toLocaleString()} waiting will be removed and ${jobs.running} running will stop. Your files aren’t touched. Work that’s still needed (thumbnails, intros, matching) is queued again by the next library scan.`}
        footer={
          <div className="flex justify-end gap-2">
            <Button onClick={() => setConfirm(false)}>Keep them</Button>
            <Button variant="danger" loading={cancel.isPending} onClick={() => cancel.mutate()}>
              Cancel all
            </Button>
          </div>
        }
      >
        {null}
      </Dialog>
    </>
  );
}

export function JobsOverview({ jobs }: { jobs: Jobs }) {
  const [queueOpen, setQueueOpen] = useState(false);
  const [recentOpen, setRecentOpen] = useState(false);
  const recent = jobs.recent ?? [];
  const types = jobs.types ?? [];
  const active = jobs.active ?? [];
  return (
    <div className="flex flex-col gap-4">
      <QueueControls jobs={jobs} />
      {types.length === 0 ? (
        <p className="text-sm text-fg-2">Nothing waiting. New files get analysed, matched and given thumbnails here as they arrive.</p>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="job-types">
          {types.map((t) => {
            const st = jobTypeStatus(t);
            return (
              <li key={t.type} className="rounded-md bg-bg-2 px-3 py-2.5" title={t.description || undefined}>
                <div className="flex items-baseline justify-between gap-3">
                  <p className="min-w-0 truncate text-sm font-medium">{t.label}</p>
                  <p className="tabular shrink-0 text-xs text-fg-1">
                    {[t.queued ? `${t.queued.toLocaleString()} waiting` : null, t.running ? `${t.running} running` : null, t.failed ? `${t.failed} failed` : null].filter(Boolean).join(' · ')}
                  </p>
                </div>
                <p className="mt-0.5 flex items-center gap-1.5 text-xs text-fg-2">
                  {st.tone === 'paused' ? <Pause className="size-3 text-warning" /> : st.tone === 'waiting' ? <Clock className="size-3" /> : <span className={cn('size-1.5 rounded-pill', toneDot[st.tone])} />}
                  {st.text}
                </p>
                {t.description ? <p className="mt-1 text-xs text-fg-3">{t.description}</p> : null}
              </li>
            );
          })}
        </ul>
      )}

      {active.length ? (
        <div>
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-fg-2">Running now</p>
          <ul className="flex flex-col gap-2 text-sm" data-testid="jobs-active">
            {active.map((j) => (
              <li key={j.id}>
                <div className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate">{j.label}</span>
                  <span className="tabular shrink-0 text-xs text-fg-2">{j.progress != null ? `${Math.round(j.progress * 100)}%` : `started ${formatRelative(j.startedAt)}`}</span>
                </div>
                {j.progress != null ? (
                  <div className="mt-1 h-1 overflow-hidden rounded-pill bg-bg-3">
                    <div className="h-full bg-accent transition-[width]" style={{ width: `${Math.round(j.progress * 100)}%` }} />
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {jobs.queued > 0 ? (
          <Button size="sm" variant="secondary" icon={<ListOrdered className="size-4" />} data-testid="jobs-show-queue" onClick={() => setQueueOpen(true)}>
            See what’s waiting
          </Button>
        ) : null}
        {recent.length ? (
          <Button
            size="sm"
            variant="secondary"
            icon={<ChevronDown className={cn('size-4 transition-transform', recentOpen && 'rotate-180')} />}
            aria-expanded={recentOpen}
            aria-controls="jobs-recent"
            data-testid="jobs-recent-toggle"
            onClick={() => setRecentOpen((o) => !o)}
          >
            {recentOpen ? 'Hide recent jobs' : `Recent jobs (${recent.length})`}
          </Button>
        ) : null}
      </div>
      {recentOpen && recent.length ? (
        <ul id="jobs-recent" className="flex max-h-60 flex-col gap-1.5 overflow-y-auto pr-3 text-sm" data-testid="jobs-recent">
          {recent.map((j) => (
            <li key={j.id} className="flex items-center gap-2">
              <span className={cn('size-2 shrink-0 rounded-pill', j.status === 'failed' ? 'bg-danger' : j.status === 'running' ? 'bg-accent' : j.status === 'done' ? 'bg-success' : 'bg-fg-3')} />
              <span className="min-w-0 flex-1 truncate" title={j.error ?? undefined}>
                {j.label}
              </span>
              <span className="tabular shrink-0 text-xs text-fg-2">
                {j.progress != null && j.status === 'running' ? `${Math.round(j.progress * 100)}%` : formatRelative(j.finishedAt ?? j.createdAt)}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <QueueSheet open={queueOpen} onOpenChange={setQueueOpen} types={types} />
    </div>
  );
}

function QueueSheet({ open, onOpenChange, types }: { open: boolean; onOpenChange: (o: boolean) => void; types: JobTypeSummary[] }) {
  const [type, setType] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['admin', 'jobs', 'queued', type],
    queryFn: async () => asArray<JobInfo>(await api.get<unknown>('/api/admin/jobs', { query: { status: 'queued', order: 'next', limit: '300', ...(type ? { type } : {}) } })),
    enabled: open,
    refetchInterval: open ? 5000 : false,
  });
  const labelOf = (t: string) => types.find((x) => x.type === t)?.label ?? t;
  const waiting = types.filter((t) => t.queued > 0);
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Waiting jobs" description="In the order they’ll run. Higher-priority work (new files, things you asked for) jumps ahead." testId="jobs-queue">
      {waiting.length > 1 ? (
        <div className="mb-3 flex flex-wrap gap-1.5">
          {[{ type: null as string | null, label: 'All' }, ...waiting.map((t) => ({ type: t.type as string | null, label: `${t.label} (${t.queued})` }))].map((o) => (
            <button
              key={o.type ?? 'all'}
              type="button"
              onClick={() => setType(o.type)}
              className={cn('rounded-pill px-3 py-1 text-xs font-medium', type === o.type ? 'bg-fg-0 text-bg-0' : 'bg-bg-2 text-fg-1 hover:bg-bg-3')}
            >
              {o.label}
            </button>
          ))}
        </div>
      ) : null}
      {q.isPending ? (
        <Skeleton className="h-40" />
      ) : (
        <ol className="flex flex-col divide-y divide-line-1 text-sm">
          {(q.data ?? []).map((j, i) => {
            const later = j.error && j.error.length ? j.error : null;
            return (
              <li key={j.id} className="flex items-center gap-3 py-2">
                <span className="tabular w-8 shrink-0 text-right text-xs text-fg-3">{i + 1}</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate">{j.label}</p>
                  <p className="truncate text-xs text-fg-2">
                    {labelOf(j.type)}
                    {later ? ` · ${later}` : ''}
                  </p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {q.data && q.data.length >= 300 ? <p className="mt-2 text-xs text-fg-2">Showing the next 300.</p> : null}
    </Sheet>
  );
}
