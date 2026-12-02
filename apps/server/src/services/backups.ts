/**
 * Backups and database upkeep (Settings → Server → Backups).
 *
 * A backup is a .tar holding a consistent snapshot of the database (SQLite's online backup, safe
 * while opex is busy) and a readable settings.json. They're saved in the backups folder: on a
 * schedule (keeping the last N scheduled ones), or with Back up now (kept until deleted).
 *
 * Restoring can't swap the database under a running server, so it's staged: the chosen backup's
 * database is checked and written next to the live one as `opex.db.restore`, a backup of the
 * database as it is now is saved first, and opex restarts. On the way up, before the database
 * opens, the staged file takes its place (the old one is kept as `opex.db.before-restore`).
 *
 * Upkeep runs weekly when nothing is playing: prune what's no longer needed, `PRAGMA optimize`,
 * `ANALYZE`, a WAL checkpoint, a VACUUM only when over a fifth of the file is free pages, and a
 * quick integrity check.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import Database from 'better-sqlite3';
import { and, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import {
  backupKindOf,
  isBackupName,
  lastSlot,
  nextSlot,
  type BackupFile,
  type BackupKind,
  type BackupsInfo,
  type RestoreResult,
  type UpkeepResult,
} from '@opex/shared';
import { HttpError } from '../auth/auth';
import type { Ctx } from '../context';
import { latestMigrationAt } from '../db';
import { authSessions, jobs, libraries, mediaFiles } from '../db/schema';
import { installKind } from './updates';

const LAST_BACKUP_KEY = 'backup_last';
const LAST_SCHEDULED_KEY = 'backup_last_scheduled';
const LAST_UPKEEP_KEY = 'upkeep_last';
const HOUR = 60 * 60 * 1000;
/** A missed slot still runs if opex comes back within this long (e.g. the PC was asleep). */
const CATCH_UP_MS = 12 * HOUR;
const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'latin1');

// ── tar (written and read by hand: no extra dependencies) ────────────────

function tarHeader(name: string, size: number, mtimeMs: number): Buffer {
  const b = Buffer.alloc(512, 0);
  b.write(name.slice(0, 99), 0, 'utf8');
  b.write('0000644\0', 100, 'ascii');
  b.write('0000000\0', 108, 'ascii');
  b.write('0000000\0', 116, 'ascii');
  b.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 'ascii');
  b.write(`${Math.floor(mtimeMs / 1000).toString(8).padStart(11, '0')}\0`, 136, 'ascii');
  b.write('        ', 148, 'ascii');
  b.write('0', 156, 'ascii');
  b.write('ustar\0', 257, 'ascii');
  b.write('00', 263, 'ascii');
  let sum = 0;
  for (const byte of b) sum += byte;
  b.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  return b;
}

export async function* tarStream(entries: { name: string; file?: string; data?: Buffer }[]): AsyncGenerator<Buffer> {
  const now = Date.now();
  for (const e of entries) {
    const size = e.data ? e.data.length : fs.statSync(e.file!).size;
    yield tarHeader(e.name, size, now);
    if (e.data) yield e.data;
    else {
      for await (const chunk of fs.createReadStream(e.file!)) yield chunk as Buffer;
    }
    const pad = (512 - (size % 512)) % 512;
    if (pad) yield Buffer.alloc(pad, 0);
  }
  yield Buffer.alloc(1024, 0);
}

/** Copy one file out of a tar; false when it isn't there. */
export async function extractTarEntry(tarPath: string, entry: string, outPath: string): Promise<boolean> {
  const fd = fs.openSync(tarPath, 'r');
  try {
    const total = fs.fstatSync(fd).size;
    const header = Buffer.alloc(512);
    let pos = 0;
    while (pos + 512 <= total) {
      fs.readSync(fd, header, 0, 512, pos);
      if (header.every((b) => b === 0)) return false;
      const name = header.toString('utf8', 0, 100).replace(/\0.*$/s, '');
      const size = Number.parseInt(header.toString('ascii', 124, 136).replace(/[\0 ]/g, '') || '0', 8);
      if (!Number.isFinite(size) || size < 0) return false;
      const start = pos + 512;
      if (name === entry || name === `./${entry}`) {
        if (start + size > total) return false;
        await pipeline(size ? fs.createReadStream(tarPath, { start, end: start + size - 1 }) : Readable.from([]), fs.createWriteStream(outPath));
        return true;
      }
      pos = start + Math.ceil(size / 512) * 512;
    }
    return false;
  } finally {
    fs.closeSync(fd);
  }
}

function fileSize(p: string): number {
  try {
    return fs.statSync(p).size;
  } catch {
    return 0;
  }
}

/** The database file plus its write-ahead log. */
function dbBytes(dbPath: string): number {
  return fileSize(dbPath) + fileSize(`${dbPath}-wal`);
}

function stampNow(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/**
 * Before the database opens: if a restore was staged, put it in place. The database being
 * replaced is kept as `<db>.before-restore` (its WAL is folded in first, so it's whole).
 */
export function applyStagedRestore(dbPath: string, log?: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void }): boolean {
  const staged = `${dbPath}.restore`;
  if (!fs.existsSync(staged)) return false;
  try {
    if (fs.existsSync(dbPath)) {
      // Fold the WAL into the old file so the kept copy is complete, then close it.
      try {
        const old = new Database(dbPath);
        old.pragma('wal_checkpoint(TRUNCATE)');
        old.close();
      } catch {
        /* a damaged database is exactly when you restore; keep it as it is */
      }
      fs.rmSync(`${dbPath}.before-restore`, { force: true });
      fs.renameSync(dbPath, `${dbPath}.before-restore`);
    }
    fs.rmSync(`${dbPath}-wal`, { force: true });
    fs.rmSync(`${dbPath}-shm`, { force: true });
    fs.renameSync(staged, dbPath);
    log?.info({ db: dbPath }, 'restored the database from a backup');
    return true;
  } catch (err) {
    log?.warn({ err: (err as Error).message }, 'could not put the restored database in place');
    return false;
  }
}

export class BackupService {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private upkeepRunning = false;

  constructor(
    private readonly ctx: Ctx,
    private readonly now: () => Date = () => new Date(),
  ) {}

  defaultDir(): string {
    return path.join(this.ctx.config.dataDir, 'backups');
  }

  dir(): string {
    const d = this.ctx.settings.get().backupDir.trim();
    return d ? path.resolve(d) : this.defaultDir();
  }

  private get dbPath(): string {
    return this.ctx.config.dbPath;
  }

  start(): void {
    const tick = () => void this.tick().catch((err: unknown) => this.ctx.log.warn({ err: (err as Error).message }, 'backup schedule failed'));
    this.timer = setInterval(tick, 60_000);
    this.timer.unref?.();
    const first = setTimeout(tick, 30_000);
    first.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Run what's due: the scheduled backup, then weekly upkeep (when nothing is playing). */
  async tick(): Promise<void> {
    const s = this.ctx.settings.get();
    const now = this.now();
    const slot = lastSlot(now, s.backupSchedule, s.backupTime, s.backupWeekday);
    const lastScheduled = this.ctx.settings.getValue<string>(LAST_SCHEDULED_KEY);
    if (slot && now.getTime() - slot.getTime() < CATCH_UP_MS && (!lastScheduled || new Date(lastScheduled) < slot) && !this.running) {
      // Marked first, so a failure isn't retried every minute; it shows on the page instead.
      this.ctx.settings.setValue(LAST_SCHEDULED_KEY, now.toISOString());
      await this.create('scheduled').catch(() => undefined);
    }
    const up = this.upkeepSlot(now);
    const lastUpkeep = this.ctx.settings.getValue<UpkeepResult>(LAST_UPKEEP_KEY);
    if (
      s.dbUpkeep &&
      up &&
      now.getTime() - up.getTime() < CATCH_UP_MS &&
      (!lastUpkeep || new Date(lastUpkeep.at) < up) &&
      !this.upkeepRunning &&
      !this.running &&
      !this.ctx.playback.isBusy()
    ) {
      this.upkeep();
    }
  }

  /** Weekly, half an hour after the backup time on the backup weekday. */
  private upkeepSlot(now: Date): Date | null {
    const s = this.ctx.settings.get();
    const later = new Date(now.getTime() - 30 * 60_000);
    const slot = lastSlot(later, 'weekly', s.backupTime, s.backupWeekday);
    return slot ? new Date(slot.getTime() + 30 * 60_000) : null;
  }

  list(): BackupFile[] {
    const dir = this.dir();
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return [];
    }
    return names
      .filter(isBackupName)
      .flatMap((name) => {
        try {
          const st = fs.statSync(path.join(dir, name));
          return st.isFile() ? [{ name, size: st.size, createdAt: st.mtime.toISOString(), kind: backupKindOf(name) }] : [];
        } catch {
          return [];
        }
      })
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }

  info(): BackupsInfo {
    const s = this.ctx.settings.get();
    const now = this.now();
    const dir = this.dir();
    let free: number | null = null;
    try {
      const st = fs.statfsSync(fs.existsSync(dir) ? dir : this.ctx.config.dataDir);
      free = st.bavail * st.bsize;
    } catch {
      free = null;
    }
    const up = this.upkeepSlot(now);
    const lastUpkeep = this.ctx.settings.getValue<UpkeepResult>(LAST_UPKEEP_KEY) ?? null;
    return {
      dir,
      defaultDir: this.defaultDir(),
      files: this.list(),
      lastBackup: this.ctx.settings.getValue<BackupsInfo['lastBackup']>(LAST_BACKUP_KEY) ?? null,
      nextBackupAt: nextSlot(now, s.backupSchedule, s.backupTime, s.backupWeekday)?.toISOString() ?? null,
      running: this.running,
      upkeep: {
        last: lastUpkeep,
        nextAt: s.dbUpkeep && up ? new Date(up.getTime() + 7 * 24 * HOUR).toISOString() : null,
        running: this.upkeepRunning,
      },
      dbBytes: dbBytes(this.dbPath),
      freeBytes: free,
      restorePending: fs.existsSync(`${this.dbPath}.restore`),
    };
  }

  private settingsJson(): Buffer {
    const ctx = this.ctx;
    return Buffer.from(
      JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          version: ctx.config.version,
          settings: ctx.settings.get(),
          tmdbApiKeySet: !!ctx.settings.tmdbKey(),
          libraries: ctx.db.select().from(libraries).all(),
          missingFiles: ctx.db.select({ n: sql<number>`count(*)` }).from(mediaFiles).where(isNotNull(mediaFiles.missingSince)).get()?.n ?? 0,
        },
        null,
        2,
      ),
    );
  }

  /** A database snapshot in a temporary file (the caller removes it). */
  async snapshot(): Promise<string> {
    const tmp = path.join(os.tmpdir(), `opex-backup-${crypto.randomBytes(6).toString('hex')}.db`);
    await this.ctx.db.$client.backup(tmp);
    return tmp;
  }

  /** The backup as a stream (the old "Download backup", built on the fly). */
  async stream(): Promise<{ stream: Readable; name: string }> {
    const tmp = await this.snapshot();
    const stream = Readable.from(tarStream([{ name: 'opex.db', file: tmp }, { name: 'settings.json', data: this.settingsJson() }]));
    const cleanup = () => fs.rm(tmp, { force: true }, () => undefined);
    stream.on('close', cleanup);
    stream.on('error', cleanup);
    return { stream, name: `opex-backup-${stampNow(this.now())}.tar` };
  }

  /** Save a backup in the backups folder. Scheduled ones beyond "Keep" are removed, oldest first. */
  async create(kind: BackupKind = 'manual'): Promise<BackupFile> {
    if (this.running) throw new HttpError(409, 'backup_running', 'A backup is already being saved');
    this.running = true;
    const dir = this.dir();
    const at = this.now();
    let name = `opex-backup-${stampNow(at)}${kind === 'manual' ? '' : `-${kind}`}.tar`;
    let tmp: string | null = null;
    try {
      fs.mkdirSync(dir, { recursive: true });
      for (let i = 2; fs.existsSync(path.join(dir, name)); i++) name = name.replace(/(-\d+)?(-scheduled|-before-restore)?\.tar$/, `-${i}$2.tar`);
      tmp = await this.snapshot();
      const part = path.join(dir, `${name}.part`);
      await pipeline(Readable.from(tarStream([{ name: 'opex.db', file: tmp }, { name: 'settings.json', data: this.settingsJson() }])), fs.createWriteStream(part));
      fs.renameSync(part, path.join(dir, name));
      this.ctx.settings.setValue(LAST_BACKUP_KEY, { at: at.toISOString(), ok: true, error: null, name });
      if (kind === 'scheduled') this.prune();
      this.ctx.log.info({ name, dir, kind }, 'backup saved');
      const st = fs.statSync(path.join(dir, name));
      return { name, size: st.size, createdAt: st.mtime.toISOString(), kind };
    } catch (err) {
      const message = (err as NodeJS.ErrnoException).code === 'EACCES' || (err as NodeJS.ErrnoException).code === 'EPERM'
        ? `opex can’t write to ${dir}`
        : (err as Error).message;
      this.ctx.settings.setValue(LAST_BACKUP_KEY, { at: at.toISOString(), ok: false, error: message, name: null });
      this.ctx.log.warn({ err: message, dir }, 'backup failed');
      fs.rm(path.join(dir, `${name}.part`), { force: true }, () => undefined);
      throw err instanceof HttpError ? err : new HttpError(500, 'backup_failed', message);
    } finally {
      if (tmp) fs.rm(tmp, { force: true }, () => undefined);
      this.running = false;
    }
  }

  /** Keep the newest `backupKeep` scheduled backups. */
  prune(): number {
    const keep = this.ctx.settings.get().backupKeep;
    const old = this.list()
      .filter((f) => f.kind === 'scheduled')
      .slice(keep);
    for (const f of old) fs.rmSync(path.join(this.dir(), f.name), { force: true });
    return old.length;
  }

  /** The path of a saved backup, or a 404. */
  file(name: string): string {
    if (!isBackupName(name)) throw new HttpError(404, 'not_found', 'No such backup');
    const p = path.join(this.dir(), name);
    if (!fs.existsSync(p)) throw new HttpError(404, 'not_found', 'No such backup');
    return p;
  }

  remove(name: string): void {
    fs.rmSync(this.file(name), { force: true });
  }

  /**
   * Check a database file is one opex can use: SQLite, not damaged, has opex's tables, and isn't
   * from a newer opex than this one.
   */
  checkDatabase(file: string): void {
    const head = Buffer.alloc(16);
    const fd = fs.openSync(file, 'r');
    try {
      fs.readSync(fd, head, 0, 16, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (!head.equals(SQLITE_MAGIC)) throw new HttpError(400, 'not_a_backup', 'That isn’t an opex backup (no database in it)');
    let db: Database.Database | null = null;
    try {
      db = new Database(file, { readonly: true, fileMustExist: true });
      const check = db.pragma('quick_check', { simple: true });
      if (check !== 'ok') throw new HttpError(400, 'backup_damaged', `The backup’s database is damaged (${String(check)})`);
      const hasUsers = db.prepare("select 1 from sqlite_master where type = 'table' and name = 'users'").get();
      if (!hasUsers) throw new HttpError(400, 'not_a_backup', 'That database isn’t from opex');
      const newest = db.prepare('select max(created_at) as at from __drizzle_migrations').get() as { at: number | null } | undefined;
      const ours = latestMigrationAt();
      if (newest?.at && ours && Number(newest.at) > ours) {
        throw new HttpError(400, 'backup_too_new', 'That backup is from a newer version of opex. Update opex first, then restore it.');
      }
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(400, 'not_a_backup', `Couldn’t read the backup’s database (${(err as Error).message})`);
    } finally {
      db?.close();
    }
  }

  /**
   * Stage a restore from a backup file (a saved one, or an upload: .tar, or a bare opex.db) and
   * restart. The current database is backed up first.
   */
  async restoreFrom(file: string): Promise<RestoreResult> {
    const staged = `${this.dbPath}.restore`;
    const work = `${staged}.part`;
    try {
      const head = Buffer.alloc(16);
      const fd = fs.openSync(file, 'r');
      try {
        fs.readSync(fd, head, 0, 16, 0);
      } finally {
        fs.closeSync(fd);
      }
      if (head.equals(SQLITE_MAGIC)) fs.copyFileSync(file, work);
      else if (!(await extractTarEntry(file, 'opex.db', work))) throw new HttpError(400, 'not_a_backup', 'That isn’t an opex backup (no opex.db in it)');
      this.checkDatabase(work);
      let safety: string | null = null;
      try {
        safety = (await this.create('before-restore')).name;
      } catch (err) {
        throw new HttpError(500, 'backup_failed', `Didn’t restore: couldn’t back up the current database first (${(err as Error).message})`);
      }
      fs.renameSync(work, staged);
      this.ctx.log.warn({ from: path.basename(file), safety }, 'restore staged; restarting');
      const restarting = installKind() !== 'other' && !!this.ctx.requestRestart;
      // Answer first, then restart.
      setTimeout(() => this.ctx.requestRestart?.(), 500).unref?.();
      return { restarting, safetyBackup: safety };
    } finally {
      fs.rmSync(work, { force: true });
    }
  }

  /** Tidy and optimise the database now. Synchronous: SQLite blocks while it works. */
  upkeep(): UpkeepResult {
    const started = Date.now();
    this.upkeepRunning = true;
    const client = this.ctx.db.$client;
    const before = dbBytes(this.dbPath);
    const pruned = { sessions: 0, jobs: 0, usage: 0 };
    let vacuumed = false;
    let integrity = 'ok';
    let error: string | null = null;
    try {
      const nowIso = new Date().toISOString();
      pruned.sessions = this.ctx.db.delete(authSessions).where(lt(authSessions.expiresAt, nowIso)).run().changes;
      const monthAgo = new Date(Date.now() - 30 * 24 * HOUR).toISOString();
      pruned.jobs = this.ctx.db
        .delete(jobs)
        .where(and(inArray(jobs.status, ['done', 'failed']), lt(jobs.finishedAt, monthAgo)))
        .run().changes;
      pruned.usage = this.ctx.usage?.prune() ?? 0;
      client.pragma('optimize');
      client.exec('ANALYZE');
      client.pragma('wal_checkpoint(TRUNCATE)');
      const pages = Number(client.pragma('page_count', { simple: true }));
      const free = Number(client.pragma('freelist_count', { simple: true }));
      if (pages > 0 && free / pages > 0.2) {
        client.exec('VACUUM');
        client.pragma('wal_checkpoint(TRUNCATE)');
        vacuumed = true;
      }
      integrity = String(client.pragma('quick_check', { simple: true }));
      if (integrity !== 'ok') this.ctx.log.error({ integrity }, 'database quick check found a problem');
    } catch (err) {
      error = (err as Error).message;
      this.ctx.log.warn({ err: error }, 'database upkeep failed');
    } finally {
      this.upkeepRunning = false;
    }
    const result: UpkeepResult = {
      at: this.now().toISOString(),
      ok: !error && integrity === 'ok',
      freedBytes: Math.max(0, before - dbBytes(this.dbPath)),
      vacuumed,
      pruned,
      integrity,
      durationMs: Date.now() - started,
      error,
    };
    this.ctx.settings.setValue(LAST_UPKEEP_KEY, result);
    this.ctx.log.info({ ...result, pruned }, 'database upkeep done');
    return result;
  }
}
