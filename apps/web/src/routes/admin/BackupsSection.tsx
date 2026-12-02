/**
 * Settings → Server → Backups: the schedule, saved backups (download, restore, delete), restoring
 * from a file, and weekly database upkeep.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, Download, HardDriveDownload, RotateCcw, Sparkles, Trash2, Upload } from 'lucide-react';
import type { BackupFile, BackupsInfo, RestoreResult, ServerSettings, UpkeepResult } from '@opex/shared';
import { api, errorMessage } from '@/lib/api';
import { formatBytes, formatDate, formatRelative, formatUntil, plural } from '@/lib/format';
import { toast } from '@/lib/toast';
import { Button, IconButton, buttonClass } from '@/components/ui/Button';
import { Select, SettingRow, Switch } from '@/components/ui/Controls';
import { SettingsSection } from '@/components/ui/Settings';
import { Dialog } from '@/components/ui/Sheet';
import { ErrorState, Skeleton } from '@/components/ui/States';
import type { ServerDraft } from '@/routes/settings/serverDraft';

const KEY = ['admin', 'backups'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const KIND_LABEL: Record<BackupFile['kind'], string | null> = { manual: null, scheduled: 'Scheduled', 'before-restore': 'Before a restore' };

const when = (iso: string) => formatDate(iso, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

function useBackups() {
  return useQuery({ queryKey: KEY, queryFn: () => api.get<BackupsInfo>('/api/admin/backups'), refetchInterval: (q) => (q.state.data?.running || q.state.data?.upkeep.running ? 2000 : false) });
}

/** After a restore: wait for opex to go down and come back, then reload. */
function useReloadAfterRestart(active: boolean) {
  useEffect(() => {
    if (!active) return;
    let wentDown = false;
    const started = Date.now();
    const t = window.setInterval(() => {
      fetch('/api/health', { cache: 'no-store' })
        .then((r) => {
          if (!r.ok) wentDown = true;
          else if (wentDown || Date.now() - started > 20_000) window.location.reload();
        })
        .catch(() => {
          wentDown = true;
        });
    }, 1500);
    return () => window.clearInterval(t);
  }, [active]);
}

export function BackupsSection({ d }: { d: ServerDraft }) {
  const { s, set, num } = d;
  const qc = useQueryClient();
  const q = useBackups();
  const [restoring, setRestoring] = useState<BackupFile | null>(null);
  const [deleting, setDeleting] = useState<BackupFile | null>(null);
  const [upload, setUpload] = useState<File | null>(null);
  const [restarting, setRestarting] = useState<RestoreResult | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  useReloadAfterRestart(!!restarting?.restarting);
  const refresh = () => void qc.invalidateQueries({ queryKey: KEY });

  const backUp = useMutation({
    mutationFn: () => api.post<BackupFile>('/api/admin/backups'),
    onSuccess: (f) => {
      toast({ title: 'Backup saved', description: `${f.name} · ${formatBytes(f.size)}`, variant: 'success' });
      refresh();
    },
    onError: (e) => {
      toast({ title: 'Couldn’t save a backup', description: errorMessage(e), variant: 'error' });
      refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (name: string) => api.del(`/api/admin/backups/${encodeURIComponent(name)}`),
    onSuccess: () => {
      setDeleting(null);
      refresh();
    },
    onError: (e) => toast({ title: 'Couldn’t delete it', description: errorMessage(e), variant: 'error' }),
  });
  const restore = useMutation({
    mutationFn: (what: { name: string } | { file: File }) => {
      if ('name' in what) return api.post<RestoreResult>(`/api/admin/backups/${encodeURIComponent(what.name)}/restore`);
      const form = new FormData();
      form.append('file', what.file);
      return api.post<RestoreResult>('/api/admin/backups-restore', form);
    },
    onSuccess: (r) => {
      setRestoring(null);
      setUpload(null);
      setRestarting(r);
      refresh();
    },
    onError: (e) => toast({ title: 'Didn’t restore', description: errorMessage(e), variant: 'error' }),
  });
  const upkeep = useMutation({
    mutationFn: () => api.post<UpkeepResult>('/api/admin/backups/upkeep'),
    onSuccess: (r) => {
      toast({
        title: r.ok ? 'Database optimised' : 'Database upkeep found a problem',
        description: r.ok ? upkeepSummary(r) : (r.error ?? r.integrity),
        variant: r.ok ? 'success' : 'error',
      });
      refresh();
    },
    onError: (e) => toast({ title: 'Couldn’t optimise the database', description: errorMessage(e), variant: 'error' }),
  });

  const info = q.data;
  const confirmOpen = !!restoring || !!upload;

  return (
    <>
      {restarting || info?.restorePending ? (
        <div className="mb-6 rounded-lg border border-accent/40 bg-accent-soft px-4 py-3 text-sm" role="status" data-testid="restore-pending">
          {restarting?.restarting
            ? 'Restoring: opex is restarting with the backup. This page reloads when it’s back.'
            : 'The backup is ready to restore. Restart opex to finish (it goes in place as opex starts).'}
        </div>
      ) : null}

      <SettingsSection
        title="Scheduled backups"
        description="A backup holds the database (users, watch history, playlists, settings) and a readable copy of the settings, not your media. Keep is how many scheduled backups to hold on to; older ones are removed. Ones you save yourself stay until you delete them."
      >
        <div className="-mx-4 grid grid-cols-2 divide-line-1 lg:grid-cols-4 lg:divide-x" data-setting-row>
          <ScheduleCell label="Back up" htmlFor="st-bk-sched">
            <Select id="st-bk-sched" value={s.backupSchedule} onChange={(e) => set('backupSchedule', e.target.value as ServerSettings['backupSchedule'])} className="w-full">
              <option value="off">Never</option>
              <option value="daily">Every day</option>
              <option value="weekly">Every week</option>
            </Select>
          </ScheduleCell>
          <ScheduleCell label="On" htmlFor="st-bk-day">
            <Select
              id="st-bk-day"
              value={s.backupSchedule === 'weekly' ? s.backupWeekday : 'any'}
              disabled={s.backupSchedule !== 'weekly'}
              onChange={(e) => set('backupWeekday', Number(e.target.value))}
              className="w-full"
            >
              {s.backupSchedule === 'weekly' ? null : <option value="any">{s.backupSchedule === 'daily' ? 'Every day' : '—'}</option>}
              {DAYS.map((day, i) => (
                <option key={day} value={i}>
                  {day}
                </option>
              ))}
            </Select>
          </ScheduleCell>
          <ScheduleCell label="At" htmlFor="st-bk-time">
            <input id="st-bk-time" type="time" className="field w-full" value={s.backupTime} disabled={s.backupSchedule === 'off'} onChange={(e) => set('backupTime', e.target.value)} />
          </ScheduleCell>
          <ScheduleCell label="Keep" htmlFor="st-bk-keep">
            <input id="st-bk-keep" {...num('backupKeep', 1, 100)} className="field w-full" disabled={s.backupSchedule === 'off'} />
          </ScheduleCell>
        </div>
        <SettingRow
          title="Folder"
          htmlFor="st-bk-dir"
          description={
            <>
              Another drive is safer: a backup on the same disk goes if the disk does. Empty: <span className="font-mono break-all">{info?.defaultDir ?? 'the backups folder in opex’s data folder'}</span>
            </>
          }
        >
          <input
            id="st-bk-dir"
            className="field w-full sm:w-80"
            placeholder={info?.defaultDir ?? ''}
            value={s.backupDir}
            onChange={(e) => set('backupDir', e.target.value)}
            spellCheck={false}
          />
        </SettingRow>
      </SettingsSection>

      <SettingsSection
        title="Backups"
        description="Newest first. Download one to keep it somewhere else too."
        action={
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="primary" icon={<Archive className="size-4" />} loading={backUp.isPending || !!info?.running} onClick={() => backUp.mutate()} data-testid="backup-now">
              Back up now
            </Button>
            <Button size="sm" icon={<Upload className="size-4" />} onClick={() => fileInput.current?.click()} data-testid="restore-file">
              Restore from a file
            </Button>
            <input
              ref={fileInput}
              type="file"
              accept=".tar,.db,application/x-tar"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) setUpload(f);
                e.target.value = '';
              }}
            />
          </div>
        }
        bare
      >
        {q.isPending ? (
          <Skeleton className="h-32" />
        ) : q.isError ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : (
          <div className="flex flex-col gap-3">
            <p className="text-sm text-fg-2" data-testid="backup-status">
              {info!.lastBackup
                ? info!.lastBackup.ok
                  ? `Last backup ${formatRelative(info!.lastBackup.at)}.`
                  : `The last backup failed ${formatRelative(info!.lastBackup.at)}: ${info!.lastBackup.error ?? 'unknown error'}.`
                : 'No backups yet.'}{' '}
              {info!.nextBackupAt ? `Next ${formatUntil(info!.nextBackupAt)} (${when(info!.nextBackupAt)}).` : 'Scheduled backups are off.'}
            </p>
            <p className="text-xs break-all text-fg-3" data-testid="backup-dir">
              Saved in <span className="font-mono">{info!.dir}</span>
              {info!.freeBytes != null ? ` · ${formatBytes(info!.freeBytes)} free` : ''}
            </p>
            {info!.files.length ? (
              <ul className="flex flex-col divide-y divide-line-1 rounded-lg border border-line-2 bg-bg-1" data-testid="backup-list">
                {info!.files.map((f) => (
                  <li key={f.name} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3" data-testid="backup-row">
                    <HardDriveDownload className="size-5 shrink-0 text-fg-2" aria-hidden />
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                        {when(f.createdAt)}
                        {KIND_LABEL[f.kind] ? <span className="rounded-pill bg-bg-3 px-2 py-0.5 text-xs font-normal text-fg-1">{KIND_LABEL[f.kind]}</span> : null}
                      </p>
                      <p className="truncate text-xs text-fg-2">
                        {formatBytes(f.size)} · {f.name}
                      </p>
                    </div>
                    <div className="flex items-center gap-1">
                      <a href={`/api/admin/backups/${encodeURIComponent(f.name)}`} download className={buttonClass({ size: 'sm', variant: 'ghost' })} aria-label={`Download ${f.name}`}>
                        <Download className="size-4" /> <span className="max-sm:hidden">Download</span>
                      </a>
                      <Button size="sm" variant="ghost" icon={<RotateCcw className="size-4" />} onClick={() => setRestoring(f)} data-testid="backup-restore">
                        Restore
                      </Button>
                      <IconButton size="sm" label={`Delete ${f.name}`} onClick={() => setDeleting(f)}>
                        <Trash2 className="size-4" />
                      </IconButton>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="rounded-lg border border-dashed border-line-2 px-4 py-6 text-center text-sm text-fg-2">There are no backups in this folder.</p>
            )}
          </div>
        )}
      </SettingsSection>

      <SettingsSection title="Database upkeep" description="Keeps opex quick as the database grows. Takes a few seconds; nothing is lost.">
        <SettingRow
          title="Optimise the database every week"
          description="When nothing is playing, half an hour after the backup time: clears expired sign-ins and old finished jobs, refreshes SQLite’s statistics, gives back free space when there’s a lot, and checks the database is healthy."
        >
          <Switch label="Optimise the database every week" checked={s.dbUpkeep} onCheckedChange={(v) => set('dbUpkeep', v)} />
        </SettingRow>
        <SettingRow
          title="Database"
          description={
            info ? (
              <span data-testid="upkeep-status">
                {formatBytes(info.dbBytes)}.{' '}
                {info.upkeep.last
                  ? info.upkeep.last.ok
                    ? `Last optimised ${formatRelative(info.upkeep.last.at)} (${upkeepSummary(info.upkeep.last)}).`
                    : `Last check ${formatRelative(info.upkeep.last.at)} found a problem: ${info.upkeep.last.error ?? info.upkeep.last.integrity}. Restore a backup if things look wrong.`
                  : 'Not optimised yet.'}
              </span>
            ) : undefined
          }
        >
          <Button size="sm" icon={<Sparkles className="size-4" />} loading={upkeep.isPending} onClick={() => upkeep.mutate()} data-testid="optimise-now">
            Optimise now
          </Button>
        </SettingRow>
      </SettingsSection>

      <Dialog
        open={confirmOpen}
        onOpenChange={(o) => {
          if (!o && !restore.isPending) {
            setRestoring(null);
            setUpload(null);
          }
        }}
        title="Restore this backup?"
        description={
          restoring
            ? `Everything goes back to how it was on ${when(restoring.createdAt)}: users, watch history, playlists and settings. Changes since then are lost.`
            : `Everything goes back to how it was in ${upload?.name ?? 'the backup'}: users, watch history, playlists and settings. Changes since then are lost.`
        }
        footer={
          <div className="flex justify-end gap-2">
            <Button
              onClick={() => {
                setRestoring(null);
                setUpload(null);
              }}
              disabled={restore.isPending}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={restore.isPending}
              onClick={() => (restoring ? restore.mutate({ name: restoring.name }) : upload ? restore.mutate({ file: upload }) : undefined)}
              data-testid="confirm-restore"
            >
              Restore and restart
            </Button>
          </div>
        }
      >
        <p className="text-sm text-fg-2">
          opex saves a backup of the database as it is now first (“Before a restore”), so you can go back. It then restarts, which stops anything playing.
        </p>
      </Dialog>

      <Dialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title="Delete this backup?"
        description={deleting ? `${when(deleting.createdAt)} · ${formatBytes(deleting.size)}. This can’t be undone.` : undefined}
        footer={
          <div className="flex justify-end gap-2">
            <Button onClick={() => setDeleting(null)}>Cancel</Button>
            <Button variant="danger" loading={remove.isPending} onClick={() => deleting && remove.mutate(deleting.name)}>
              Delete
            </Button>
          </div>
        }
      >
        {null}
      </Dialog>
    </>
  );
}

function upkeepSummary(r: UpkeepResult): string {
  const bits = [r.freedBytes > 0 ? `freed ${formatBytes(r.freedBytes)}` : 'nothing to free'];
  if (r.pruned.sessions) bits.push(`${plural(r.pruned.sessions, 'expired sign-in')} cleared`);
  if (r.pruned.jobs) bits.push(`${plural(r.pruned.jobs, 'old job')} cleared`);
  return bits.join(', ');
}

function ScheduleCell({ label, htmlFor, children }: { label: string; htmlFor: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5 px-4 py-3.5">
      <label htmlFor={htmlFor} className="text-base font-medium">
        {label}
      </label>
      {children}
    </div>
  );
}
