/** Settings → Server → Backups: saved backups, the schedule, and database upkeep. */

export type BackupKind = 'manual' | 'scheduled' | 'before-restore';

export interface BackupFile {
  /** File name in the backups folder ("opex-backup-20261201-033000-scheduled.tar"). */
  name: string;
  size: number;
  createdAt: string;
  kind: BackupKind;
}

export interface UpkeepResult {
  at: string;
  ok: boolean;
  /** Bytes the database file (and its write-ahead log) shrank by. */
  freedBytes: number;
  /** Whether it was rebuilt to give back free space (only when over a fifth of it was free). */
  vacuumed: boolean;
  pruned: { sessions: number; jobs: number; usage: number };
  /** "ok", or the first problem SQLite's quick check found. */
  integrity: string;
  durationMs: number;
  error: string | null;
}

export interface BackupsInfo {
  /** The folder backups go in, and the default when none is set. */
  dir: string;
  defaultDir: string;
  files: BackupFile[];
  lastBackup: { at: string; ok: boolean; error: string | null; name: string | null } | null;
  /** When the next scheduled backup runs (null: schedule off). */
  nextBackupAt: string | null;
  running: boolean;
  upkeep: { last: UpkeepResult | null; nextAt: string | null; running: boolean };
  /** The database's size now, and the space left where backups go. */
  dbBytes: number;
  freeBytes: number | null;
  /** A restore is waiting for opex to restart. */
  restorePending: boolean;
}

export interface RestoreResult {
  /** opex is restarting by itself (installed copies); false: restart it to finish. */
  restarting: boolean;
  /** The backup of the database as it was, kept in the backups folder. */
  safetyBackup: string | null;
}

/** The kind of a backup from its file name. */
export function backupKindOf(name: string): BackupKind {
  return name.endsWith('-scheduled.tar') ? 'scheduled' : name.endsWith('-before-restore.tar') ? 'before-restore' : 'manual';
}

/** Only opex's own backup names: no folders, no other files. */
export function isBackupName(name: string): boolean {
  return /^opex-backup-[0-9A-Za-z-]{1,80}\.tar$/.test(name);
}

/**
 * The most recent scheduled time at or before `now` (local time): daily at `time`, or weekly on
 * `weekday` (0 = Sunday) at `time`. Null when the schedule is off.
 */
export function lastSlot(now: Date, schedule: 'off' | 'daily' | 'weekly', time: string, weekday = 0): Date | null {
  if (schedule === 'off') return null;
  const [h = 3, m = 0] = time.split(':').map(Number);
  const slot = new Date(now);
  slot.setHours(h, m, 0, 0);
  if (schedule === 'daily') {
    if (slot > now) slot.setDate(slot.getDate() - 1);
    return slot;
  }
  slot.setDate(slot.getDate() - ((slot.getDay() - weekday + 7) % 7));
  if (slot > now) slot.setDate(slot.getDate() - 7);
  return slot;
}

/** The next scheduled time after `now`. */
export function nextSlot(now: Date, schedule: 'off' | 'daily' | 'weekly', time: string, weekday = 0): Date | null {
  const last = lastSlot(now, schedule, time, weekday);
  if (!last) return null;
  const next = new Date(last);
  next.setDate(next.getDate() + (schedule === 'daily' ? 1 : 7));
  return next;
}
