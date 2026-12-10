import {
  libraryInputSchema,
  serverSettingsSchema,
  setupAdminSchema,
  setupTmdbSchema,
  type Library,
  type Me,
  type SetupStatus,
} from '@opex/shared';
import { sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { hashPassword, HttpError, requireAdmin } from '../auth/auth';
import { ipKey } from '../auth/loginThrottle';
import { isDirectLocal, SetupCode, setupCodeMatches } from '../auth/setupCode';
import type { Ctx } from '../context';
import { libraries, users } from '../db/schema';
import { listLibraries } from '../library/summaries';
import { getTmdb, TmdbError } from '../metadata/tmdb';
import { getPrefs } from '../services/prefs';
import { settingsResponse } from './admin';
import { createLibrary, validateLibraryPaths } from './libraries';

const TMDB_SKIPPED = 'setup_tmdb_skipped';
const TRANSCODING_DONE = 'setup_transcoding_done';

export const setupTranscodingSchema = serverSettingsSchema
  .pick({ hardwareAcceleration: true, maxTranscodes: true, toneMapping: true, defaultRemoteQuality: true, encoderPreset: true })
  .partial();

/** Accepts one library, an array, or { libraries: [...] }. */
const setupLibrariesBody = z.union([
  libraryInputSchema,
  z.array(libraryInputSchema).min(1).max(20),
  z.object({ libraries: z.array(libraryInputSchema).min(1).max(20) }),
]);

function userCount(ctx: Ctx): number {
  return ctx.db.select({ n: sql<number>`count(*)` }).from(users).get()?.n ?? 0;
}
function adminCount(ctx: Ctx): number {
  return ctx.db.select({ n: sql<number>`count(*)` }).from(users).where(sql`${users.isAdmin} = 1`).get()?.n ?? 0;
}

export function setupStatus(ctx: Ctx): SetupStatus {
  const hasAdmin = adminCount(ctx) > 0;
  const hasTmdbKey = !!ctx.settings.tmdbKey();
  const libraryCount = ctx.db.select({ n: sql<number>`count(*)` }).from(libraries).get()?.n ?? 0;
  const complete = hasAdmin && ctx.settings.setupComplete();
  let step: SetupStatus['step'];
  if (complete) step = 'done';
  else if (!hasAdmin) step = 'admin';
  else if (!hasTmdbKey && ctx.settings.getValue<boolean>(TMDB_SKIPPED) !== true) step = 'tmdb';
  else if (libraryCount === 0) step = 'libraries';
  else if (ctx.settings.getValue<boolean>(TRANSCODING_DONE) !== true) step = 'transcoding';
  else step = 'scan';
  return { complete, hasAdmin, hasTmdbKey, libraryCount, step };
}

export async function setupRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  /** Setup is open only until it's completed; afterwards everything but status is 403. */
  const guard = (req: FastifyRequest, opts: { admin: boolean }) => {
    if (setupStatus(ctx).complete) throw new HttpError(403, 'setup_complete', 'Setup has already been completed');
    if (opts.admin) {
      if (!req.user) throw new HttpError(401, 'unauthorized', 'Create the admin account first');
      requireAdmin(req);
    }
  };

  // A fresh server prints its setup code at start (see auth/setupCode.ts).
  const setupCode = new SetupCode(ctx.config.dataDir, ctx.log);
  if (userCount(ctx) === 0) setupCode.current();

  app.get('/setup/status', async (req): Promise<SetupStatus> => {
    const status = setupStatus(ctx);
    return { ...status, setupCodeRequired: !status.hasAdmin && userCount(ctx) === 0 && !isDirectLocal(req) };
  });

  app.post('/setup/admin', { config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: (req) => ipKey(req.ip) } } }, async (req, reply) => {
    guard(req, { admin: false });
    if (userCount(ctx) > 0) throw new HttpError(403, 'admin_exists', 'An account already exists');
    const body = setupAdminSchema.parse(req.body);
    if (!isDirectLocal(req) && !setupCodeMatches(setupCode.current(), body.setupCode)) {
      throw new HttpError(403, 'setup_code', 'Enter the setup code from the server’s log (also saved as setup-code.txt in its data folder)');
    }
    const passwordHash = await hashPassword(body.password);
    // Re-check after the (slow) hash so two racing requests can't both create an admin.
    const user = ctx.db.$client.transaction(() => {
      if (userCount(ctx) > 0) return null;
      return ctx.db.insert(users).values({ username: body.username, passwordHash, isAdmin: true }).returning().get();
    })();
    if (!user) throw new HttpError(403, 'admin_exists', 'An account already exists');
    setupCode.clear();
    const { token, expiresAt } = ctx.auth.createSession(user.id, req.headers['user-agent'], req.ip);
    ctx.auth.setCookie(req, reply, token, expiresAt);
    ctx.log.info({ username: user.username }, 'admin account created');
    const me: Me = { id: user.id, username: user.username, isAdmin: true, prefs: getPrefs(ctx, user.id) };
    return reply.status(201).send(me);
  });

  app.post('/setup/tmdb', async (req) => {
    guard(req, { admin: true });
    const body = setupTmdbSchema.parse(req.body);
    const key = body.apiKey.trim();
    if (!key) {
      if (!body.skipValidation) throw new HttpError(400, 'tmdb_key_required', 'Enter a TMDB API key or skip this step');
      ctx.settings.setValue(TMDB_SKIPPED, true);
      return setupStatus(ctx);
    }
    if (!body.skipValidation) {
      let ok: boolean;
      try {
        ok = await getTmdb(ctx).validateKey(key);
      } catch (err) {
        const msg = err instanceof TmdbError ? err.message : (err as Error).message;
        throw new HttpError(502, 'tmdb_unreachable', `Couldn't reach TMDB to check the key: ${msg}`);
      }
      if (!ok) throw new HttpError(400, 'invalid_tmdb_key', 'TMDB rejected that API key');
    }
    ctx.settings.setTmdbKey(key);
    ctx.settings.setValue(TMDB_SKIPPED, false);
    return setupStatus(ctx);
  });

  app.post('/setup/libraries', async (req, reply) => {
    guard(req, { admin: true });
    const body = setupLibrariesBody.parse(req.body);
    const inputs = Array.isArray(body) ? body : 'libraries' in body ? body.libraries : [body];
    // Validate every folder before creating anything.
    for (const input of inputs) validateLibraryPaths(ctx, input.paths);
    for (const input of inputs) {
      const row = createLibrary(ctx, input);
      ctx.events.broadcast({ type: 'library-changed', libraryId: row.id });
    }
    const all: Library[] = listLibraries(ctx);
    return reply.status(201).send(all);
  });

  app.post('/setup/transcoding', async (req) => {
    guard(req, { admin: true });
    const patch = setupTranscodingSchema.parse(req.body ?? {});
    ctx.settings.update(patch);
    ctx.settings.setValue(TRANSCODING_DONE, true);
    return settingsResponse(ctx);
  });

  app.post('/setup/complete', async (req) => {
    guard(req, { admin: true });
    ctx.settings.setSetupComplete(true);
    ctx.settings.setValue(TRANSCODING_DONE, true);
    ctx.library.scanAll('full');
    ctx.log.info('setup completed; first scan queued');
    return setupStatus(ctx);
  });

  app.get('/setup/hw', async (req) => {
    guard(req, { admin: true });
    const info = ctx.hw.info();
    return info.lastProbeAt ? info : await ctx.hw.probe();
  });

  app.post('/setup/benchmark', async (req) => {
    guard(req, { admin: true });
    return ctx.hw.benchmark();
  });
}
