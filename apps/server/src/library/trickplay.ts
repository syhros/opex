/**
 * Trickplay sprite sheets: one 320px-wide thumbnail every `interval` seconds,
 * tiled 10×10 per JPEG, written to `<trickplay root>/<fileId>/<n>.jpg` (services/storage.ts).
 */
import { spawn } from 'node:child_process';
import { lowPriority } from './background';
import fs from 'node:fs';
import path from 'node:path';
import type { TrickplayInfo } from '@opex/shared';
import { and, eq } from 'drizzle-orm';
import type { Ctx } from '../context';
import { libraries, mediaFiles, mediaStreams } from '../db/schema';
import { isInsideRoots } from './paths';
import { trickplayRoot } from '../services/storage';
import { guardedInput } from '../playback/inputGuard';

export const TILE_WIDTH = 320;
export const COLUMNS = 10;
export const ROWS = 10;

export function trickplayDir(ctx: Ctx, fileId: number): string {
  return path.join(trickplayRoot(ctx), String(fileId));
}

export function getTrickplayInfo(ctx: Ctx, fileId: number): TrickplayInfo | null {
  const row = ctx.db.select({ trickplay: mediaFiles.trickplay }).from(mediaFiles).where(eq(mediaFiles.id, fileId)).get();
  const t = row?.trickplay;
  if (!t) return null;
  return {
    intervalS: t.intervalS,
    tileWidth: t.tileWidth,
    tileHeight: t.tileHeight,
    columns: t.columns,
    rows: t.rows,
    count: t.count,
    urlTemplate: `/api/files/${fileId}/trickplay/{index}.jpg`,
  };
}

/** Absolute path of sprite `index` for a file, or null if it doesn't exist. */
export function trickplaySheetPath(ctx: Ctx, fileId: number, index: number): string | null {
  const row = ctx.db.select({ trickplay: mediaFiles.trickplay }).from(mediaFiles).where(eq(mediaFiles.id, fileId)).get();
  if (!row?.trickplay || index < 0 || index >= row.trickplay.sheets) return null;
  const p = path.join(trickplayDir(ctx, fileId), `${index}.jpg`);
  return fs.existsSync(p) ? p : null;
}

export function buildTrickplayArgs(input: string, outPattern: string, intervalS: number): string[] {
  return [
    '-hide_banner',
    '-loglevel', 'error',
    '-nostdin',
    '-y',
    '-skip_frame', 'nokey',
    ...guardedInput(input),
    '-map', '0:v:0',
    '-an', '-sn', '-dn',
    '-vf', `fps=1/${intervalS},scale=${TILE_WIDTH}:-2,tile=${COLUMNS}x${ROWS}`,
    '-q:v', '5',
    '-f', 'image2',
    '-start_number', '0',
    outPattern,
  ];
}

function runFfmpeg(ffmpeg: string, args: string[], signal: AbortSignal, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = lowPriority(spawn(ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] }));
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    const onAbort = () => child.kill('SIGKILL');
    signal.addEventListener('abort', onAbort, { once: true });
    child.stderr.on('data', (b: Buffer) => {
      if (err.length < 4000) err += b.toString('utf8');
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      if (code === 0) resolve();
      else reject(new Error(signal.aborted ? 'trickplay aborted' : err.trim().split('\n').pop() || `ffmpeg exited with ${code}`));
    });
  });
}

/** Job: generate sprite sheets for one file. */
export async function generateTrickplay(ctx: Ctx, fileId: number, signal: AbortSignal): Promise<TrickplayInfo | null> {
  const file = ctx.db.select().from(mediaFiles).where(eq(mediaFiles.id, fileId)).get();
  if (!file || file.missingSince || file.probeState !== 'done' || !file.duration) return null;
  const lib = ctx.db.select().from(libraries).where(eq(libraries.id, file.libraryId)).get();
  if (!lib || !isInsideRoots(lib.paths, file.path)) throw new Error('file is outside its library roots');
  const video = ctx.db
    .select()
    .from(mediaStreams)
    .where(and(eq(mediaStreams.fileId, fileId), eq(mediaStreams.type, 'video')))
    .orderBy(mediaStreams.idx)
    .get();
  if (!video?.width || !video.height) return null;

  const intervalS = ctx.settings.get().trickplayIntervalS;
  const tileHeight = Math.max(2, Math.round((TILE_WIDTH * video.height) / video.width / 2) * 2);
  const count = Math.max(1, Math.ceil(file.duration / intervalS));
  const sheets = Math.ceil(count / (COLUMNS * ROWS));

  const finalDir = trickplayDir(ctx, fileId);
  const tmpDir = `${finalDir}.tmp-${process.pid}`;
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.mkdirSync(tmpDir, { recursive: true });
  try {
    const timeoutMs = Math.max(120_000, file.duration * 1000);
    await runFfmpeg(ctx.config.ffmpegPath, buildTrickplayArgs(file.path, path.join(tmpDir, '%d.jpg'), intervalS), signal, timeoutMs);
    const produced = fs.readdirSync(tmpDir).filter((f) => /^\d+\.jpg$/.test(f)).length;
    if (!produced) throw new Error('ffmpeg produced no sprite sheets');
    fs.rmSync(finalDir, { recursive: true, force: true });
    fs.renameSync(tmpDir, finalDir);
    const info = { intervalS, tileWidth: TILE_WIDTH, tileHeight, columns: COLUMNS, rows: ROWS, count, sheets: Math.min(sheets, produced) };
    ctx.db.update(mediaFiles).set({ trickplay: info }).where(eq(mediaFiles.id, fileId)).run();
    return getTrickplayInfo(ctx, fileId);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
