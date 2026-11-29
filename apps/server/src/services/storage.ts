/**
 * Where opex keeps what it can rebuild: timeline thumbnails (trickplay), resized images,
 * transcodes and the hardware probe. By default the thumbnails sit in the data folder and the
 * rest in CACHE_DIR; an admin can move all of it to another folder (another drive, so making
 * thumbnails doesn't compete with reading the media). The database stays in the data folder:
 * moving that needs a restart, which the opex Server tray does.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { CacheMoveStatus, StorageInfo } from '@opex/shared';
import { HttpError } from '../auth/auth';
import type { Ctx } from '../context';

const KEY = 'cache_location';

/** The chosen cache folder, or null for the defaults. */
function override(ctx: Ctx): string | null {
  const v = ctx.settings.getValue<string | null>(KEY);
  return typeof v === 'string' && v ? v : null;
}

/** Root for resized images, transcodes and the hardware probe. */
export function cacheRoot(ctx: Ctx): string {
  return override(ctx) ?? ctx.config.cacheDir;
}

/** Root for timeline thumbnails. */
export function trickplayRoot(ctx: Ctx): string {
  const o = override(ctx);
  return o ? path.join(o, 'trickplay') : path.join(ctx.config.dataDir, 'trickplay');
}

/** The folders a move carries, as [now, after] for a cache at `to` (null = the defaults). */
function movedDirs(ctx: Ctx, to: string | null): [string, string][] {
  return [
    [trickplayRoot(ctx), to ? path.join(to, 'trickplay') : path.join(ctx.config.dataDir, 'trickplay')],
    [path.join(cacheRoot(ctx), 'img'), path.join(to ?? ctx.config.cacheDir, 'img')],
  ];
}

const IDLE: CacheMoveStatus = { state: 'idle', copiedBytes: 0, totalBytes: 0, message: null, target: null };
let status: CacheMoveStatus = IDLE;

/** For tests: forget the last move. */
export function resetCacheMoveStatus(): void {
  status = IDLE;
}

function freeBytes(dir: string): number | null {
  try {
    const s = fs.statfsSync(dir);
    return s.bavail * s.bsize;
  } catch {
    return null;
  }
}

export function storageInfo(ctx: Ctx): StorageInfo {
  const o = override(ctx);
  return {
    dataDir: ctx.config.dataDir,
    cacheDir: o ?? ctx.config.cacheDir,
    trickplayDir: trickplayRoot(ctx),
    customCache: o !== null,
    defaultCacheDir: ctx.config.cacheDir,
    dataFreeBytes: freeBytes(ctx.config.dataDir),
    cacheFreeBytes: freeBytes(o ?? ctx.config.cacheDir),
    managedByTray: process.env.OPEX_HOST === 'tray',
    move: status,
  };
}

/** Every file under `dir` with its size (none if it doesn't exist). */
function listFiles(dir: string): { file: string; size: number }[] {
  const out: { file: string; size: number }[] = [];
  const walk = (d: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out.push({ file: p, size: fs.statSync(p).size });
    }
  };
  walk(dir);
  return out;
}

const same = (a: string, b: string) => path.relative(path.resolve(a), path.resolve(b)) === '';
const inside = (child: string, parent: string) => {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/**
 * Check the destination and start moving the cache there in the background (null = back to
 * the default folders). Progress is in storageInfo().move.
 */
export function startCacheMove(ctx: Ctx, target: string | null): CacheMoveStatus {
  if (status.state === 'moving') throw new HttpError(409, 'busy', 'The cache is already being moved');
  if (ctx.playback.listStats().length) throw new HttpError(409, 'streams', 'Stop what’s playing first: open streams use the cache');
  let to: string | null = null;
  if (target !== null) {
    if (!path.isAbsolute(target)) throw new HttpError(400, 'bad_path', 'Choose a full folder path, e.g. E:\\opex-cache');
    to = path.resolve(target);
    if (same(to, ctx.config.cacheDir)) to = null;
  }
  const from = override(ctx);
  if ((to === null && from === null) || (to !== null && from !== null && same(from, to))) {
    throw new HttpError(400, 'same', 'The cache is already there');
  }
  if (to) {
    if (same(to, ctx.config.dataDir)) throw new HttpError(400, 'bad_path', 'Choose a folder of its own, not the data folder itself');
    for (const [now] of movedDirs(ctx, to)) {
      if (inside(to, now)) throw new HttpError(400, 'bad_path', 'Choose a folder outside the current cache');
    }
    try {
      fs.mkdirSync(to, { recursive: true });
      const probe = path.join(to, `.opex-write-test-${process.pid}`);
      fs.writeFileSync(probe, 'ok');
      fs.rmSync(probe);
    } catch (err) {
      throw new HttpError(400, 'not_writable', `opex can’t write to that folder (${(err as Error).message})`);
    }
  }
  const pairs = movedDirs(ctx, to);
  const files = pairs.flatMap(([src, dest]) => listFiles(src).map((f) => ({ ...f, dest: path.join(dest, path.relative(src, f.file)) })));
  const totalBytes = files.reduce((n, f) => n + f.size, 0);
  const free = freeBytes(to ?? ctx.config.cacheDir);
  if (free !== null && free < totalBytes * 1.05) {
    throw new HttpError(400, 'no_space', `Not enough free space there: the cache needs ${(totalBytes / 1024 ** 3).toFixed(1)} GB`);
  }
  status = { state: 'moving', copiedBytes: 0, totalBytes, message: 'Pausing background jobs', target: to };
  void runMove(ctx, to, pairs, files).catch((err: Error) => {
    ctx.log.error({ err: err.message }, 'cache move failed');
    status = { ...status, state: 'error', message: `The move stopped (${err.message}). The cache is still in its old place.` };
  });
  return status;
}

async function runMove(ctx: Ctx, to: string | null, pairs: [string, string][], files: { file: string; size: number; dest: string }[]): Promise<void> {
  const wasPaused = ctx.jobs.isPaused;
  // Thumbnail jobs write into the cache: hold them (they go back in the queue) while it moves.
  ctx.jobs.pause();
  try {
    await ctx.jobs.settle(60_000);
    status = { ...status, message: 'Copying' };
    let copied = 0;
    for (const f of files) {
      await fs.promises.mkdir(path.dirname(f.dest), { recursive: true });
      await fs.promises.copyFile(f.file, f.dest);
      copied += f.size;
      status = { ...status, copiedBytes: copied };
    }
    // Everything is in the new place: switch to it, then remove the old copy.
    ctx.settings.setValue(KEY, to ?? ''); // '' = the defaults (the settings table has no nulls)
    fs.mkdirSync(path.join(cacheRoot(ctx), 'transcode'), { recursive: true });
    status = { ...status, message: 'Removing the old copy' };
    for (const [src, dest] of pairs) {
      if (!same(src, dest)) await fs.promises.rm(src, { recursive: true, force: true }).catch(() => undefined);
    }
    status = { state: 'done', copiedBytes: copied, totalBytes: status.totalBytes, message: null, target: to };
    ctx.log.info({ to: to ?? 'default', bytes: copied }, 'cache moved');
  } finally {
    if (!wasPaused) ctx.jobs.resume();
  }
}
