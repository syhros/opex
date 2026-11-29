import pino from 'pino';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb } from '../src/db';
import { jobs } from '../src/db/schema';
import { EventBus } from '../src/services/events';
import { JobQueue } from '../src/services/jobs';

const until = async (cond: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe('job queue: holding disk-heavy work back during playback', () => {
  let db: ReturnType<typeof openDb>;
  let q: JobQueue;
  beforeEach(() => {
    db = openDb(':memory:');
    q = new JobQueue(db, pino({ level: 'silent' }), new EventBus());
  });
  afterEach(async () => {
    await q.stop();
    db.$client.close();
  });

  it('does not start gated job types, then runs them once the gate opens', async () => {
    let busy = true;
    const ran: string[] = [];
    q.register('thumbs', async () => void ran.push('thumbs'));
    q.register('probe', async () => void ran.push('probe'));
    q.setGate((type) => type === 'thumbs' && busy);
    q.start();
    q.enqueue('thumbs', {});
    q.enqueue('probe', {});
    await until(() => ran.includes('probe'));
    await new Promise((r) => setTimeout(r, 1200)); // a couple of polls
    expect(ran).toEqual(['probe']);
    busy = false;
    await until(() => ran.includes('thumbs'), 3000);
  });

  it('stops a running job and puts it back in the queue without using up an attempt', async () => {
    let starts = 0;
    q.register(
      'thumbs',
      (_p, jc) =>
        new Promise<void>((resolve, reject) => {
          starts++;
          if (starts > 1) return resolve();
          jc.signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
      { maxAttempts: 1 },
    );
    q.start();
    const id = q.enqueue('thumbs', {})!;
    await until(() => starts === 1);
    expect(q.yieldRunning(['thumbs'])).toBe(1);
    // Back in the queue (not failed, despite maxAttempts 1), and it runs again to completion.
    await until(() => db.select().from(jobs).where(eq(jobs.id, id)).get()?.status === 'done', 4000);
    expect(starts).toBe(2);
  });
});

describe('job queue: summary for the admin dashboard', () => {
  let db: ReturnType<typeof openDb>;
  let q: JobQueue;
  beforeEach(() => {
    db = openDb(':memory:');
    q = new JobQueue(db, pino({ level: 'silent' }), new EventBus());
  });
  afterEach(async () => {
    await q.stop();
    db.$client.close();
  });

  it('counts waiting, running, failed and later jobs per type, with how many run at once', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    q.register('thumbs', () => gate, { concurrency: 1 });
    q.register('subs', async () => undefined, { concurrency: 2 });
    q.start();
    for (let i = 0; i < 3; i++) q.enqueue('thumbs', { i });
    q.enqueue('subs', {}, { delayMs: 3_600_000 });
    await until(() => q.summary().find((s) => s.type === 'thumbs')?.running === 1);
    const s = q.summary();
    expect(s.find((x) => x.type === 'thumbs')).toMatchObject({ queued: 2, running: 1, failed: 0, later: 0, concurrency: 1 });
    expect(s.find((x) => x.type === 'subs')).toMatchObject({ queued: 1, running: 0, later: 1, concurrency: 2 });
    expect(Date.parse(s.find((x) => x.type === 'subs')!.nextRunAt!)).toBeGreaterThan(Date.now());
    expect(q.runningJobs()).toHaveLength(1);
    release();
    await until(() => q.summary().find((x) => x.type === 'thumbs') === undefined);
  });

  it('reports a gated type as held back', () => {
    q.setGate((type) => type === 'thumbs');
    expect(q.isGated('thumbs')).toBe(true);
    expect(q.isGated('probe')).toBe(false);
  });
});

describe('job queue: polling', () => {
  it('keeps one polling loop when a handler enqueues before its first await', async () => {
    const db = openDb(':memory:');
    const q = new JobQueue(db, pino({ level: 'silent' }), new EventBus());
    let spawned = 0;
    q.register('chain', async () => {
      // Synchronous enqueue: kick() runs while tick() is still on the stack.
      if (spawned < 5) {
        spawned++;
        q.enqueue('chain', {});
      }
      await Promise.resolve();
    });
    // The gate is asked once per registered type on every tick: count the ticks.
    let ticks = 0;
    q.setGate(() => {
      ticks++;
      return false;
    });
    q.start();
    q.enqueue('chain', {});
    await until(() => spawned === 5 && q.counts().queued === 0 && q.counts().running === 0);
    await new Promise((r) => setTimeout(r, 300));
    ticks = 0;
    await new Promise((r) => setTimeout(r, 3100)); // idle: one loop polls once a second
    await q.stop();
    db.$client.close();
    expect(ticks).toBeLessThanOrEqual(4);
    expect(ticks).toBeGreaterThanOrEqual(2);
  });
});

describe('job queue: shutting down', () => {
  it('waits for running handlers and puts aborted jobs back in the queue, not failed', async () => {
    const db = openDb(':memory:');
    const q = new JobQueue(db, pino({ level: 'silent' }), new EventBus());
    let started = false;
    let unwound = false;
    q.register('long', (_p, jc) => {
      started = true;
      return new Promise((_resolve, reject) => {
        jc.signal.addEventListener('abort', () =>
          // Cleaning up takes a moment (e.g. a killed ffmpeg exiting).
          setTimeout(() => {
            unwound = true;
            reject(new Error('aborted'));
          }, 150),
        );
      });
    });
    q.start();
    const id = q.enqueue('long', {})!;
    await until(() => started);
    await q.stop();
    expect(unwound).toBe(true); // stop() returned only after the handler had finished
    const row = db.select().from(jobs).where(eq(jobs.id, id)).get()!;
    expect(row.status).toBe('queued');
    expect(row.attempts).toBe(0); // shutdown doesn't use up an attempt
    db.$client.close();
  });

  it('marks a job that finished during shutdown as done', async () => {
    const db = openDb(':memory:');
    const q = new JobQueue(db, pino({ level: 'silent' }), new EventBus());
    let started = false;
    q.register('quick', async () => {
      started = true;
      await new Promise((r) => setTimeout(r, 100)); // ignores the abort and completes
    });
    q.start();
    const id = q.enqueue('quick', {})!;
    await until(() => started);
    await q.stop();
    expect(db.select().from(jobs).where(eq(jobs.id, id)).get()!.status).toBe('done');
    db.$client.close();
  });
});

describe('job queue: pause and cancel everything', () => {
  let db: ReturnType<typeof openDb>;
  let q: JobQueue;
  beforeEach(() => {
    db = openDb(':memory:');
    q = new JobQueue(db, pino({ level: 'silent' }), new EventBus());
  });
  afterEach(async () => {
    await q.stop();
    db.$client.close();
  });

  /** A job that runs until it's aborted. */
  const blocking = (starts: { n: number }) => (_p: unknown, jc: { signal: AbortSignal }) =>
    new Promise<void>((_resolve, reject) => {
      starts.n++;
      jc.signal.addEventListener('abort', () => reject(new Error('aborted')));
    });

  it('pausing puts running jobs back (no attempt used) and starts nothing until resumed', async () => {
    const starts = { n: 0 };
    const done: string[] = [];
    q.register('thumbs', blocking(starts) as never);
    q.register('probe', async () => void done.push('probe'));
    q.start();
    const id = q.enqueue('thumbs', {})!;
    await until(() => starts.n === 1);
    q.pause();
    expect(q.isPaused).toBe(true);
    await until(() => db.select().from(jobs).where(eq(jobs.id, id)).get()?.status === 'queued');
    expect(db.select().from(jobs).where(eq(jobs.id, id)).get()?.attempts).toBe(0);
    q.enqueue('probe', {});
    await new Promise((r) => setTimeout(r, 300));
    expect(done).toEqual([]);
    expect(starts.n).toBe(1);
    q.resume();
    await until(() => done.includes('probe') && starts.n === 2);
  });

  it('cancelling removes waiting jobs and stops running ones, without retrying them', async () => {
    const starts = { n: 0 };
    q.register('thumbs', blocking(starts) as never, { concurrency: 1, maxAttempts: 3 });
    q.start();
    q.enqueue('thumbs', {});
    q.enqueue('thumbs', {});
    q.enqueue('thumbs', {});
    await until(() => starts.n === 1);
    const r = q.cancelAll();
    expect(r).toEqual({ queued: 2, running: 1 });
    await until(() => db.select().from(jobs).all().length === 0);
    await new Promise((r2) => setTimeout(r2, 300));
    expect(starts.n).toBe(1);
  });
});
