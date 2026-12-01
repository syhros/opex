import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { historyImportSchema, missingScanSchema, subtitleDownloadSchema, settingsPatchSchema, type DashboardResponse, type JobInfo, type JobTypeSummary, type SettingsResponse } from '@opex/shared';
import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { HttpError, requireAdmin } from '../auth/auth';
import type { Ctx } from '../context';
import { items, jobs, libraries, mediaFiles, type Job } from '../db/schema';
import { OpenSubtitlesError, osCredentials, setOsCredentials, testOpenSubtitles } from '../metadata/opensubtitles';
import { cancelMissingScan, missingScanStatus, queuePicks, startMissingScan } from '../metadata/subtitleFinder';
import { getTmdb } from '../metadata/tmdb';
import { importWatchHistory } from '../services/importHistory';
import { cacheRoot, startCacheMove, storageInfo, trickplayRoot } from '../services/storage';

export function settingsResponse(ctx: Ctx): SettingsResponse {
  const os = osCredentials(ctx);
  return {
    ...ctx.settings.get(),
    tmdbApiKeySet: !!ctx.settings.tmdbKey(),
    openSubtitlesApiKeySet: !!os.apiKey,
    openSubtitlesUsername: os.username,
    openSubtitlesPasswordSet: !!os.password,
  };
}

// ── Disk usage (cached; walking artwork dirs on every dashboard poll is wasteful) ──

const sizeCache = new Map<string, { at: number; bytes: number }>();

async function dirSize(dir: string): Promise<number> {
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) {
        try {
          total += (await fs.promises.stat(p)).size;
        } catch {
          // vanished
        }
      }
    }
  }
  return total;
}

async function cachedDirSize(dir: string, maxAgeMs = 60_000): Promise<number> {
  const hit = sizeCache.get(dir);
  if (hit && Date.now() - hit.at < maxAgeMs) return hit.bytes;
  const bytes = await dirSize(dir);
  sizeCache.set(dir, { at: Date.now(), bytes });
  return bytes;
}

// ── Jobs ─────────────────────────────────────────────────────────────────

function jobLabel(ctx: Ctx, job: Job): string {
  const p = job.payload ?? {};
  const fileName = (id: unknown) => {
    const f = typeof id === 'number' ? ctx.db.select({ path: mediaFiles.path }).from(mediaFiles).where(eq(mediaFiles.id, id)).get() : undefined;
    return f ? path.basename(f.path) : `file ${String(id)}`;
  };
  switch (job.type) {
    case 'scan': {
      const lib = typeof p.libraryId === 'number' ? ctx.db.select({ name: libraries.name }).from(libraries).where(eq(libraries.id, p.libraryId)).get() : undefined;
      return `${p.mode === 'full' ? 'Full scan' : 'Scan'}: ${lib?.name ?? `library ${String(p.libraryId)}`}`;
    }
    case 'probe':
      return `Analyse ${fileName(p.fileId)}`;
    case 'trickplay':
      return `Thumbnails for ${fileName(p.fileId)}`;
    case 'intro': {
      const season = typeof p.seasonId === 'number' ? ctx.db.select({ title: items.title, showId: items.showId }).from(items).where(eq(items.id, p.seasonId)).get() : undefined;
      const show = season?.showId ? ctx.db.select({ title: items.title }).from(items).where(eq(items.id, season.showId)).get() : undefined;
      return `Find intros: ${show?.title ?? 'show'} ${season?.title ?? ''}`.trim();
    }
    case 'subtitles':
      return `Subtitles for ${fileName(p.fileId)}`;
    case 'subtitle-sync': {
      const it = typeof p.itemId === 'number' ? ctx.db.select({ title: items.title }).from(items).where(eq(items.id, p.itemId)).get() : undefined;
      return `Sync subtitles: ${it?.title ?? `item ${String(p.itemId)}`}`;
    }
    case 'match': {
      if (Array.isArray(p.personIds)) return `Fetch ${p.personIds.length} biographies`;
      const it = typeof p.itemId === 'number' ? ctx.db.select({ title: items.title }).from(items).where(eq(items.id, p.itemId)).get() : undefined;
      return `${p.mode === 'refresh' ? 'Refresh' : 'Match'} ${it?.title ?? `item ${String(p.itemId)}`}`;
    }
    case 'artwork':
      return `Download ${Array.isArray(p.imageIds) ? p.imageIds.length : 0} images`;
    default:
      return job.type;
  }
}

const JOB_TYPES: Record<string, { label: string; description: string }> = {
  scan: { label: 'Library scans', description: 'Looks through your folders for new, changed and removed files.' },
  probe: { label: 'File analysis', description: 'Reads each new file’s video, audio and subtitle tracks.' },
  match: { label: 'Matching', description: 'Finds each title on TMDB and fetches its details.' },
  artwork: { label: 'Artwork', description: 'Downloads posters, backdrops and logos.' },
  trickplay: { label: 'Timeline thumbnails', description: 'Makes the preview pictures shown while you drag the timeline. Reads each whole file, so it pauses while anyone is watching.' },
  intro: { label: 'Intro detection', description: 'Finds the theme tune in each season for Skip Intro. Pauses while anyone is watching.' },
  credits: { label: 'Credits detection', description: 'Finds where the credits start, for Up Next.' },
  subtitles: { label: 'Subtitle downloads', description: 'Fetches missing subtitles from OpenSubtitles, within its daily limit.' },
  'subtitle-sync': { label: 'Subtitle sync', description: 'Lines every subtitle in a series up with the speech, from Sync all subtitles.' },
};

export function jobTypeSummaries(ctx: Ctx): JobTypeSummary[] {
  const now = Date.now();
  return ctx.jobs.summary().map((r) => {
    const meta = JOB_TYPES[r.type] ?? { label: r.type, description: '' };
    const paused: JobTypeSummary['paused'] =
      r.queued > 0 && !r.running && ctx.jobs.isGated(r.type) ? 'watching' : r.queued > 0 && !r.running && r.later === r.queued && r.nextRunAt && Date.parse(r.nextRunAt) > now ? 'scheduled' : null;
    return { ...r, ...meta, paused };
  });
}

export function jobInfo(ctx: Ctx, job: Job): JobInfo {
  return {
    id: job.id,
    type: job.type,
    status: job.status,
    progress: job.progress,
    error: job.error,
    label: jobLabel(ctx, job),
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
  };
}

// ── Backup (tar written by hand: no extra deps) ──────────────────────────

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

async function* tarStream(entries: { name: string; file?: string; data?: Buffer }[]): AsyncGenerator<Buffer> {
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

export async function adminRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const admin = {
    preHandler: async (req: FastifyRequest) => {
      requireAdmin(req);
    },
  };

  app.get('/admin/dashboard', admin, async () => {
    const counts = ctx.jobs.counts();
    const count = (where: ReturnType<typeof and>) => ctx.db.select({ n: sql<number>`count(*)` }).from(items).where(where).get()?.n ?? 0;
    const settings = ctx.settings.get();
    const [artworkBytes, imgCacheBytes, trickplayBytes, subtitleBytes] = await Promise.all([
      cachedDirSize(path.join(ctx.config.dataDir, 'artwork')),
      cachedDirSize(path.join(cacheRoot(ctx), 'img')),
      cachedDirSize(trickplayRoot(ctx)),
      cachedDirSize(path.join(ctx.config.dataDir, 'subtitles')),
    ]);
    const res: DashboardResponse = {
      streams: ctx.playback.listStats(),
      jobs: { ...counts, paused: ctx.jobs.isPaused, recent: ctx.jobs.recent(20).map((j) => jobInfo(ctx, j)), types: jobTypeSummaries(ctx), active: ctx.jobs.runningJobs().map((j) => jobInfo(ctx, j)) },
      scans: ctx.library.scanStatus(),
      cache: {
        transcodeBytes: ctx.playback.cacheBytes(),
        artworkBytes: artworkBytes + imgCacheBytes,
        trickplayBytes,
        subtitleBytes,
        limitBytes: Math.round(settings.cacheLimitGb * 1024 ** 3),
      },
      library: {
        movies: count(eq(items.kind, 'movie')),
        shows: count(eq(items.kind, 'show')),
        episodes: count(eq(items.kind, 'episode')),
        files: ctx.db.select({ n: sql<number>`count(*)` }).from(mediaFiles).get()?.n ?? 0,
        unmatched: count(and(inArray(items.kind, ['movie', 'show']), eq(items.matchState, 'unmatched'))),
      },
      hw: ctx.hw.info(),
      version: ctx.config.version,
      uptimeS: Math.round((Date.now() - ctx.startedAt) / 1000),
    };
    return res;
  });

  app.get('/admin/streams', admin, async () => ctx.playback.listStats());

  app.delete('/admin/streams/:sid', admin, async (req) => {
    const { sid } = z.object({ sid: z.string().min(1).max(64) }).parse(req.params);
    const ok = await ctx.playback.stopSession(sid, 'Stopped by an administrator');
    if (!ok) throw new HttpError(404, 'not_found', 'No such stream');
    return { ok: true };
  });

  app.get('/admin/jobs', admin, async (req) => {
    const q = z
      .object({
        status: z.enum(['queued', 'running', 'done', 'failed']).optional(),
        type: z.string().max(32).optional(),
        limit: z.coerce.number().int().min(1).max(500).default(100),
        /** Queue order (what runs next first) instead of newest first. */
        order: z.enum(['newest', 'next']).default('newest'),
      })
      .parse(req.query);
    const conds = [];
    if (q.status) conds.push(eq(jobs.status, q.status));
    if (q.type) conds.push(eq(jobs.type, q.type));
    const rows = ctx.db
      .select()
      .from(jobs)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(...(q.order === 'next' ? [sql`${jobs.priority} DESC`, sql`${jobs.id} ASC`] : [sql`${jobs.id} DESC`]))
      .limit(q.limit)
      .all();
    return rows.map((j) => jobInfo(ctx, j));
  });

  app.post('/admin/jobs/retry-failed', admin, async () => ({ count: ctx.jobs.retryFailed() }));
  /** Pause or resume the whole queue (kept across restarts). */
  app.post('/admin/jobs/pause', admin, async () => {
    ctx.jobs.pause();
    ctx.settings.setValue('jobs.paused', true);
    return { paused: true };
  });
  app.post('/admin/jobs/resume', admin, async () => {
    ctx.settings.setValue('jobs.paused', false);
    ctx.jobs.resume();
    return { paused: false };
  });
  /** Remove every queued job and stop the running ones. */
  app.post('/admin/jobs/cancel-all', admin, async () => ctx.jobs.cancelAll());
  app.delete('/admin/jobs/failed', admin, async () => ({ count: ctx.jobs.clearFailed() }));
  /** Search TMDB again for unmatched and low-confidence titles. */
  app.post('/admin/matching/retry', admin, async () => {
    if (!getTmdb(ctx).hasKey()) throw new HttpError(409, 'no_tmdb_key', 'Set a TMDB key first');
    return { count: ctx.library.retryMatching() };
  });

  /** Sign in to OpenSubtitles with the saved key/account; reports the remaining downloads. */
  app.post('/admin/opensubtitles/test', admin, async () => {
    try {
      return await testOpenSubtitles(ctx);
    } catch (err) {
      const status = err instanceof OpenSubtitlesError && err.status >= 400 && err.status < 500 ? 400 : 502;
      throw new HttpError(status, 'opensubtitles_failed', err instanceof Error ? err.message : String(err));
    }
  });

  /** Queue subtitle downloads for every file missing one in the configured languages. */
  app.post('/admin/subtitles/download-missing', admin, async (req) => {
    const body = z.object({ libraryId: z.number().int().positive().optional(), retryNone: z.boolean().optional() }).parse(req.body ?? {});
    if (!osCredentials(ctx).apiKey) throw new HttpError(409, 'no_opensubtitles_key', 'Set an OpenSubtitles API key first');
    return { count: ctx.library.queueMissingSubtitles(body) };
  });

  /**
   * "Find missing subtitles": search OpenSubtitles (free) for every file without a subtitle
   * in a configured language and report the best match of each, for the admin to pick from.
   */
  const scanScope = (req: FastifyRequest): 'all' | number => {
    const q = z.object({ itemId: z.coerce.number().int().positive().optional() }).parse(req.query);
    return q.itemId ?? 'all';
  };
  app.post('/admin/subtitles/scan', admin, async (req) => {
    const body = missingScanSchema.parse(req.body ?? {});
    try {
      return startMissingScan(ctx, body);
    } catch (err) {
      if (err instanceof OpenSubtitlesError && err.status === 409) throw new HttpError(409, 'no_opensubtitles_key', err.message);
      throw err;
    }
  });
  app.get('/admin/subtitles/scan', admin, async (req) => missingScanStatus(ctx, scanScope(req)));
  app.delete('/admin/subtitles/scan', admin, async (req) => cancelMissingScan(ctx, scanScope(req)));

  /** Download the picked matches: queued, and spread over days when the daily limit runs out. */
  app.post('/admin/subtitles/download', admin, async (req) => {
    const body = subtitleDownloadSchema.parse(req.body);
    if (!osCredentials(ctx).apiKey) throw new HttpError(409, 'no_opensubtitles_key', 'Set an OpenSubtitles API key first');
    return { queued: queuePicks(ctx, body) };
  });

  // ── Updates ──
  app.get('/admin/update', admin, async () => ctx.updates.info());
  app.post('/admin/update/check', admin, async () => ctx.updates.check());
  /** Windows: download, verify and run the installer (opex restarts on the new version). */
  app.post('/admin/update/install', admin, async () => ctx.updates.installNow());

  /** Import watch state exported from another server (tools/plex-import). */
  app.post('/admin/import/history', { ...admin, bodyLimit: 32 * 1024 * 1024 }, async (req) => {
    const user = requireAdmin(req);
    const body = historyImportSchema.parse(req.body);
    const res = importWatchHistory(ctx, user.id, body.entries, body.dryRun);
    if (!body.dryRun && res.applied) ctx.events.broadcast({ type: 'library-changed', libraryId: 0 });
    return res;
  });

  app.get('/admin/logs', admin, async (req) => {
    const q = z
      .object({
        level: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).optional(),
        q: z.string().max(200).optional(),
        limit: z.coerce.number().int().min(1).max(2000).default(500),
      })
      .parse(req.query);
    return ctx.logRing.list({ level: q.level, q: q.q, limit: q.limit });
  });

  // ── Storage: where the data and cache folders are, and moving the cache ──
  app.get('/admin/storage', admin, async () => storageInfo(ctx));

  /** Move the cache (thumbnails, resized images, transcodes) to `path`, or back to the default with null. */
  app.post('/admin/storage/cache', admin, async (req, reply) => {
    const body = z.object({ path: z.string().trim().min(1).max(1000).nullable() }).parse(req.body ?? {});
    return reply.status(202).send(startCacheMove(ctx, body.path));
  });

  app.get('/settings', admin, async () => settingsResponse(ctx));

  app.put('/settings', admin, async (req) => {
    const body = settingsPatchSchema.parse(req.body ?? {});
    const { tmdbApiKey, openSubtitlesApiKey, openSubtitlesUsername, openSubtitlesPassword, ...rest } = body;
    ctx.settings.update(rest);
    if (openSubtitlesApiKey !== undefined || openSubtitlesUsername !== undefined || openSubtitlesPassword !== undefined) {
      setOsCredentials(ctx, { apiKey: openSubtitlesApiKey, username: openSubtitlesUsername, password: openSubtitlesPassword });
    }
    if (tmdbApiKey !== undefined) {
      const key = tmdbApiKey.trim();
      ctx.settings.setTmdbKey(key || null);
      if (key) ctx.library.matchPending();
    }
    ctx.library.onSettingsChanged();
    return settingsResponse(ctx);
  });

  app.get('/admin/hw', admin, async (req) => {
    const q = z.object({ refresh: z.enum(['true', 'false', '1', '0']).optional() }).parse(req.query);
    const info = ctx.hw.info();
    if (q.refresh === 'true' || q.refresh === '1' || !info.lastProbeAt) return ctx.hw.probe();
    return info;
  });

  app.post('/admin/hw/benchmark', admin, async () => ctx.hw.benchmark());

  app.get('/admin/backup', admin, async (_req, reply) => {
    const tmp = path.join(os.tmpdir(), `opex-backup-${crypto.randomBytes(6).toString('hex')}.db`);
    // better-sqlite3's online backup gives a consistent snapshot even while writers are active.
    await ctx.db.$client.backup(tmp);
    const settingsJson = Buffer.from(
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
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');
    const stream = Readable.from(
      tarStream([
        { name: 'opex.db', file: tmp },
        { name: 'settings.json', data: settingsJson },
      ]),
    );
    const cleanup = () => fs.rm(tmp, { force: true }, () => undefined);
    stream.on('close', cleanup);
    stream.on('error', cleanup);
    reply.header('Content-Type', 'application/x-tar');
    reply.header('Content-Disposition', `attachment; filename="opex-backup-${stamp}.tar"`);
    reply.header('Cache-Control', 'no-store');
    return reply.send(stream);
  });
}
