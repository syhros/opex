import { and, asc, desc, eq, inArray, lte, sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import type { DB } from '../db';
import { jobs, type Job } from '../db/schema';
import type { EventBus } from './events';

export interface JobContext {
  job: Job;
  /** Report 0..1 progress (throttled DB write + SSE). */
  progress(p: number): void;
  log: Logger;
  signal: AbortSignal;
  /** Put this job back in the queue until `at` (e.g. a daily quota resets) instead of finishing it. */
  deferUntil(at: Date, reason: string): void;
}

function limitOf(reg: Registration | undefined): number {
  if (!reg) return 1;
  const n = typeof reg.concurrency === 'function' ? reg.concurrency() : reg.concurrency;
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
}

export type JobHandler = (payload: Record<string, unknown>, ctx: JobContext) => Promise<void>;

interface Registration {
  handler: JobHandler;
  /** How many run at once; a function is read on every tick, so a setting applies live. */
  concurrency: number | (() => number);
  running: number;
  maxAttempts: number;
}

export interface EnqueueOptions {
  priority?: number;
  dedupeKey?: string;
  delayMs?: number;
}

/** Background jobs that read whole media files: held back while someone is watching. */
export const DISK_HEAVY_JOBS = ['trickplay', 'intro', 'file-check'] as const;

const iso = (d = new Date()) => d.toISOString();

/**
 * Small SQLite-backed job queue. Jobs survive restarts (running → queued on
 * boot), retry with exponential backoff, and are de-duplicated by key.
 */
export class JobQueue {
  private regs = new Map<string, Registration>();
  private timer: NodeJS.Timeout | null = null;
  private stopped = true;
  private controllers = new Map<number, AbortController>();
  private runningTypes = new Map<number, string>();
  /** Jobs stopped to free resources: re-queued instead of failed. */
  private yielded = new Set<number>();
  private gate: ((type: string) => boolean) | null = null;
  /** run() promises still going: stop() waits for them. */
  private inflight = new Set<Promise<void>>();
  /** Set by stop(): jobs it aborts go back in the queue without using an attempt. */
  private stopping = false;
  /** Paused by an admin: nothing new starts until resume(). */
  private paused = false;
  /** Running jobs an admin cancelled: removed instead of retried. */
  private cancelled = new Set<number>();

  constructor(
    private readonly db: DB,
    private readonly log: Logger,
    private readonly events: EventBus,
  ) {}

  register(type: string, handler: JobHandler, opts: { concurrency?: number | (() => number); maxAttempts?: number } = {}): void {
    this.regs.set(type, { handler, concurrency: opts.concurrency ?? 1, running: 0, maxAttempts: opts.maxAttempts ?? 3 });
  }

  enqueue(type: string, payload: Record<string, unknown>, opts: EnqueueOptions = {}): number | null {
    if (opts.dedupeKey) {
      const existing = this.db
        .select({ id: jobs.id })
        .from(jobs)
        .where(and(eq(jobs.dedupeKey, opts.dedupeKey), inArray(jobs.status, ['queued', 'running'])))
        .get();
      if (existing) return existing.id;
    }
    const runAfter = iso(new Date(Date.now() + (opts.delayMs ?? 0)));
    const row = this.db
      .insert(jobs)
      .values({ type, payload, priority: opts.priority ?? 0, dedupeKey: opts.dedupeKey ?? null, runAfter })
      .returning({ id: jobs.id })
      .get();
    this.kick();
    return row.id;
  }

  start(): void {
    this.stopped = false;
    this.stopping = false;
    // Crash recovery: anything left "running" is re-queued.
    this.db.update(jobs).set({ status: 'queued', startedAt: null }).where(eq(jobs.status, 'running')).run();
    this.kick();
  }

  /**
   * Stop claiming jobs, abort the running ones and wait (up to `timeoutMs`) for their handlers
   * to unwind, so nothing writes to the database after the caller closes it. Jobs cut short go
   * back in the queue; a job that still finished is recorded as done.
   */
  async stop(timeoutMs = 10_000): Promise<void> {
    this.stopped = true;
    this.stopping = true;
    if (this.timer) clearTimeout(this.timer);
    for (const c of this.controllers.values()) c.abort();
    if (!this.inflight.size) return;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
      timer.unref?.();
    });
    await Promise.race([Promise.allSettled([...this.inflight]), timeout]);
    clearTimeout(timer);
  }

  get isPaused(): boolean {
    return this.paused;
  }

  /** Stop starting jobs and put the running ones back in the queue (no attempt used). */
  pause(): void {
    this.paused = true;
    this.yieldRunning([...this.runningTypes.values()]);
  }

  resume(): void {
    this.paused = false;
    this.kick();
  }

  /** Wait (up to `timeoutMs`) until no job handler is running. True when they all finished. */
  async settle(timeoutMs = 30_000): Promise<boolean> {
    const until = Date.now() + timeoutMs;
    while (this.inflight.size) {
      if (Date.now() > until) return false;
      await new Promise((r) => setTimeout(r, 100));
    }
    return true;
  }

  /** Remove every queued job and stop the running ones. Failed jobs stay, to look at. */
  cancelAll(): { queued: number; running: number } {
    const queued = this.db.delete(jobs).where(eq(jobs.status, 'queued')).run().changes;
    let running = 0;
    for (const id of this.runningTypes.keys()) {
      this.cancelled.add(id);
      this.controllers.get(id)?.abort();
      running++;
    }
    return { queued, running };
  }

  /** Cancel queued jobs of a type (optionally matching a payload predicate). */
  cancelQueued(type: string): number {
    const r = this.db.delete(jobs).where(and(eq(jobs.type, type), eq(jobs.status, 'queued'))).run();
    return r.changes;
  }

  /**
   * Put failed jobs back in the queue with fresh attempts. A failed job whose key is
   * already queued or running (or failed more than once) is dropped instead of doubled.
   */
  retryFailed(): number {
    const sqlite = this.db.$client;
    const n = sqlite.transaction(() => {
      sqlite
        .prepare(
          `DELETE FROM jobs WHERE status = 'failed' AND dedupe_key IS NOT NULL AND (
             dedupe_key IN (SELECT dedupe_key FROM jobs WHERE status IN ('queued', 'running') AND dedupe_key IS NOT NULL)
             OR id NOT IN (SELECT MAX(id) FROM jobs WHERE status = 'failed' AND dedupe_key IS NOT NULL GROUP BY dedupe_key))`,
        )
        .run();
      return this.db
        .update(jobs)
        .set({ status: 'queued', attempts: 0, error: null, progress: null, runAfter: iso(), startedAt: null, finishedAt: null })
        .where(eq(jobs.status, 'failed'))
        .run().changes;
    })();
    if (n) this.kick();
    return n;
  }

  /** While `blocked(type)` is true, no new job of that type starts (e.g. disk-heavy work during playback). */
  setGate(blocked: (type: string) => boolean): void {
    this.gate = blocked;
  }

  /** Stop running jobs of these types and put them back in the queue (not counted as an attempt). */
  yieldRunning(types: readonly string[]): number {
    let n = 0;
    for (const [id, type] of this.runningTypes) {
      if (!types.includes(type) || this.yielded.has(id)) continue;
      this.yielded.add(id);
      this.controllers.get(id)?.abort();
      n++;
    }
    return n;
  }

  /** Delete every failed job. */
  clearFailed(): number {
    return this.db.delete(jobs).where(eq(jobs.status, 'failed')).run().changes;
  }

  counts(): { queued: number; running: number; failed: number } {
    const rows = this.db
      .select({ status: jobs.status, n: sql<number>`count(*)` })
      .from(jobs)
      .groupBy(jobs.status)
      .all();
    const get = (s: string) => rows.find((r) => r.status === s)?.n ?? 0;
    return { queued: get('queued'), running: get('running'), failed: get('failed') };
  }

  /**
   * Per job type: how many wait, run and failed, how many are scheduled for later (retry
   * back-off, quota reset), how many run at once and how long one took lately.
   */
  summary(): { type: string; queued: number; running: number; failed: number; later: number; nextRunAt: string | null; concurrency: number; avgS: number | null }[] {
    const rows = this.db.$client
      .prepare(
        `SELECT type,
                SUM(status = 'queued') AS queued,
                SUM(status = 'running') AS running,
                SUM(status = 'failed') AS failed,
                SUM(status = 'queued' AND run_after > ?) AS later,
                MIN(CASE WHEN status = 'queued' THEN run_after END) AS nextRunAt,
                AVG(CASE WHEN status = 'done' AND started_at IS NOT NULL AND finished_at IS NOT NULL
                         THEN (julianday(finished_at) - julianday(started_at)) * 86400 END) AS avgS
         FROM jobs GROUP BY type`,
      )
      .all(iso()) as { type: string; queued: number; running: number; failed: number; later: number; nextRunAt: string | null; avgS: number | null }[];
    return rows
      .filter((r) => r.queued || r.running || r.failed)
      .map((r) => ({ ...r, concurrency: limitOf(this.regs.get(r.type)), avgS: r.avgS != null ? Math.round(r.avgS) : null }))
      .sort((a, b) => b.running - a.running || b.queued - a.queued || a.type.localeCompare(b.type));
  }

  /** Whether jobs of this type are held back right now (see setGate). */
  isGated(type: string): boolean {
    return !!this.gate?.(type);
  }

  runningJobs(): Job[] {
    return this.db.select().from(jobs).where(eq(jobs.status, 'running')).orderBy(asc(jobs.startedAt)).all();
  }

  recent(limit = 30): Job[] {
    return this.db.select().from(jobs).orderBy(desc(jobs.id)).limit(limit).all();
  }

  pendingOfType(type: string): number {
    const r = this.db
      .select({ n: sql<number>`count(*)` })
      .from(jobs)
      .where(and(eq(jobs.type, type), inArray(jobs.status, ['queued', 'running'])))
      .get();
    return r?.n ?? 0;
  }

  /** Remove finished jobs older than a day to keep the table small. */
  prune(): void {
    const cutoff = iso(new Date(Date.now() - 24 * 3600 * 1000));
    this.db
      .delete(jobs)
      .where(and(inArray(jobs.status, ['done']), lte(jobs.finishedAt, cutoff)))
      .run();
  }

  private kick(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.tick(), 10);
  }

  private tick(): void {
    if (this.stopped || this.paused) return;
    let started = 0;
    for (const [type, reg] of this.regs) {
      if (this.gate?.(type)) continue;
      while (reg.running < limitOf(reg)) {
        const job = this.claim(type);
        if (!job) break;
        started++;
        reg.running++;
        const p: Promise<void> = this.run(job, reg).finally(() => {
          reg.running--;
          this.inflight.delete(p);
          this.kick();
        });
        this.inflight.add(p);
      }
    }
    // Poll for delayed/backoff jobs. A handler that enqueued synchronously above has already
    // set a kick timer: replace it, or it would start a second, permanent polling loop.
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.tick(), started > 0 ? 50 : 1000);
  }

  private claim(type: string): Job | null {
    const sqlite = this.db.$client;
    const tx = sqlite.transaction(() => {
      const job = this.db
        .select()
        .from(jobs)
        .where(and(eq(jobs.type, type), eq(jobs.status, 'queued'), lte(jobs.runAfter, iso())))
        .orderBy(desc(jobs.priority), asc(jobs.id))
        .limit(1)
        .get();
      if (!job) return null;
      this.db
        .update(jobs)
        .set({ status: 'running', startedAt: iso(), attempts: job.attempts + 1 })
        .where(eq(jobs.id, job.id))
        .run();
      return { ...job, attempts: job.attempts + 1, status: 'running' as const };
    });
    return tx();
  }

  private async run(job: Job, reg: Registration): Promise<void> {
    const ac = new AbortController();
    this.controllers.set(job.id, ac);
    this.runningTypes.set(job.id, job.type);
    const requeue = (why = 'paused (resources needed elsewhere), back in the queue') => {
      this.yielded.delete(job.id);
      this.db
        .update(jobs)
        .set({ status: 'queued', attempts: job.attempts - 1, error: null, progress: null, runAfter: iso(), startedAt: null })
        .where(eq(jobs.id, job.id))
        .run();
      this.events.broadcast({ type: 'job', id: job.id, jobType: job.type, status: 'queued', progress: null });
      log.info(why);
    };
    let lastWrite = 0;
    const log = this.log.child({ job: job.type, jobId: job.id });
    let deferred: { at: Date; reason: string } | null = null;
    const ctx: JobContext = {
      job,
      log,
      signal: ac.signal,
      deferUntil: (at, reason) => {
        deferred = { at, reason };
      },
      progress: (p) => {
        const now = Date.now();
        if (now - lastWrite < 500 && p < 1) return;
        lastWrite = now;
        this.db.update(jobs).set({ progress: p }).where(eq(jobs.id, job.id)).run();
        this.events.broadcast({ type: 'job', id: job.id, jobType: job.type, status: 'running', progress: p });
      },
    };
    const drop = () => {
      this.cancelled.delete(job.id);
      this.yielded.delete(job.id);
      this.db.delete(jobs).where(eq(jobs.id, job.id)).run();
      this.events.broadcast({ type: 'job', id: job.id, jobType: job.type, status: 'cancelled', progress: null });
      log.info('cancelled');
    };
    try {
      await reg.handler(job.payload, ctx);
      if (this.cancelled.has(job.id)) return drop();
      // A yielded job that finished anyway is redone later (its result may be partial);
      // one that finished during shutdown is simply done.
      if (this.yielded.has(job.id) && !this.stopping) return requeue();
      const d = deferred as { at: Date; reason: string } | null;
      if (d) {
        this.db
          .update(jobs)
          .set({ status: 'queued', attempts: job.attempts - 1, error: d.reason, runAfter: iso(d.at), startedAt: null })
          .where(eq(jobs.id, job.id))
          .run();
        this.events.broadcast({ type: 'job', id: job.id, jobType: job.type, status: 'queued', progress: null });
        return;
      }
      this.db.update(jobs).set({ status: 'done', finishedAt: iso(), progress: 1, error: null }).where(eq(jobs.id, job.id)).run();
      this.events.broadcast({ type: 'job', id: job.id, jobType: job.type, status: 'done', progress: 1 });
    } catch (err) {
      if (this.cancelled.has(job.id)) return drop();
      if (this.stopping) return requeue('stopped by shutdown, back in the queue');
      if (this.yielded.has(job.id)) return requeue();
      const message = err instanceof Error ? err.message : String(err);
      const retry = job.attempts < reg.maxAttempts && !ac.signal.aborted;
      log.warn({ err: message, attempt: job.attempts }, retry ? 'job failed, will retry' : 'job failed');
      this.db
        .update(jobs)
        .set(
          retry
            ? { status: 'queued', error: message, runAfter: iso(new Date(Date.now() + 2 ** job.attempts * 5000)) }
            : { status: 'failed', error: message, finishedAt: iso() },
        )
        .where(eq(jobs.id, job.id))
        .run();
      this.events.broadcast({ type: 'job', id: job.id, jobType: job.type, status: retry ? 'queued' : 'failed', progress: null });
    } finally {
      this.controllers.delete(job.id);
      this.runningTypes.delete(job.id);
    }
  }
}
