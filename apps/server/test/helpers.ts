import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app';
import { hashPassword } from '../src/auth/auth';
import type { Ctx } from '../src/context';
import { users } from '../src/db/schema';
import { createContext } from '../src/index';

export interface TestEnv {
  ctx: Ctx;
  app: FastifyInstance;
  dir: string;
  /** Cookie header for the seeded admin user. */
  cookie: string;
  adminId: number;
  close(): Promise<void>;
}

/** Fresh temp data dir + in-memory-ish SQLite + app with a logged-in admin. */
export async function createTestEnv(overrides: Record<string, unknown> = {}): Promise<TestEnv> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opex-test-'));
  const ctx = await createContext({
    dataDir: dir,
    cacheDir: path.join(dir, 'cache'),
    dbPath: path.join(dir, 'test.db'),
    workers: false,
    disableHw: true,
    sharePort: 0,
    logLevel: 'warn',
    env: 'test',
    mediaRoots: [dir],
    ...overrides,
  });
  const app = await buildApp(ctx);
  await app.ready();
  const admin = ctx.db
    .insert(users)
    .values({ username: 'admin', passwordHash: await hashPassword('password123'), isAdmin: true })
    .returning()
    .get();
  ctx.settings.setSetupComplete(true);
  const { token } = ctx.auth.createSession(admin.id, 'vitest');
  return {
    ctx,
    app,
    dir,
    cookie: `opex_session=${token}`,
    adminId: admin.id,
    async close() {
      await app.close();
      await ctx.playback.stop();
      ctx.offline.stop();
      ctx.db.$client.close();
      // Background ffmpeg (e.g. subtitle chunk prefetch) may still hold a file for a moment;
      // Windows refuses to delete it until it exits (EBUSY), so retry briefly.
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    },
  };
}
