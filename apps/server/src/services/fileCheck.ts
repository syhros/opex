/**
 * "Check files" (D15, off unless turned on in Settings): looks for video files that are damaged in
 * ways the quick read when a file is added can't see, and lists them in Needs attention.
 *
 * - **Blank stretches.** A download or copy that never finished is often the right size but full
 *   of zero bytes where the missing parts go. Small samples spread over the whole file are read
 *   (not every byte); a sample that is all zeros, with the bytes 1 MiB further on zero too, is a
 *   hole. Real video is compressed, so a megabyte of zeros inside it doesn't happen.
 * - **Files that won't open.** Permission, a locked or vanished file, an empty file.
 * - **Pictures.** One frame a minute is decoded on the CPU. If every one is black or fails to
 *   decode, or ten minutes in a row are, the file is reported.
 *
 * It runs at the lowest priority, a few files at a time, and waits while anyone is watching. Each
 * file's result is stored with the file's size, so it picks up where it left off after a restart
 * and looks again at a file that has been replaced. Files that couldn't be read at all are already
 * in Needs attention ("Couldn't read file") and aren't looked at twice.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import type { Ctx } from '../context';
import { fileChecks } from '../db/schema';
import type { JobContext } from './jobs';

export const FILE_CHECK_JOB = 'file-check';
/** Files per job run; the job goes back in the queue while there are more. */
const BATCH = 4;
/** Bytes read at each sample point. */
export const SAMPLE_BYTES = 64 * 1024;
/** A zero sample counts as a hole only if the bytes this far on are zero too. */
export const HOLE_CONFIRM_BYTES = 1024 * 1024;
/** Container headers and trailers can hold padding: leave the first and last 256 KiB out. */
const EDGE_BYTES = 256 * 1024;
/** One frame a minute, at most this many (a long file gets them spread out). */
export const MAX_FRAMES = 180;
/** Ten sampled minutes in a row black or unreadable is reported even when the rest is fine. */
export const BAD_RUN = 10;
/** The decoded picture: tiny and grey, enough to tell black from not. */
const FRAME_W = 32;
const FRAME_H = 18;

export type FileCheckState = 'ok' | 'holes' | 'unreadable' | 'black' | 'undecodable';
export interface FileCheckResult {
  state: FileCheckState;
  detail: string | null;
}

// ── Blank stretches ─────────────────────────────────────────────────────

/** Where to sample: `n` points spread evenly over the file, clear of its first and last 256 KiB. */
export function sampleOffsets(size: number, n: number): number[] {
  const from = Math.min(EDGE_BYTES, size);
  const to = Math.max(from, size - EDGE_BYTES - SAMPLE_BYTES);
  if (to <= from) return size >= SAMPLE_BYTES ? [0] : [];
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(Math.floor(from + ((to - from) * (i + 0.5)) / n));
  return out;
}

export function allZero(buf: Buffer, len = buf.length): boolean {
  for (let i = 0; i < len; i++) if (buf[i] !== 0) return false;
  return len > 0;
}

/** Offsets of the samples that are holes (all zeros, and zeros again 1 MiB on). */
export function findHoles(fd: number, size: number, samples: number): number[] {
  const buf = Buffer.alloc(SAMPLE_BYTES);
  const read = (at: number) => fs.readSync(fd, buf, 0, SAMPLE_BYTES, at);
  const holes: number[] = [];
  for (const at of sampleOffsets(size, samples)) {
    if (!allZero(buf, read(at))) continue;
    const next = at + HOLE_CONFIRM_BYTES;
    // Too near the end to confirm: a zero sample on its own there is still a blank tail.
    if (next + SAMPLE_BYTES > size || allZero(buf, read(next))) holes.push(at);
  }
  return holes;
}

const minutes = (s: number) => Math.max(0, Math.round(s / 60));
function span(fromS: number, toS: number): string {
  const a = minutes(fromS);
  const b = minutes(toS);
  return a === b ? `around ${a} min` : `from about ${a} to ${b} min`;
}

export function describeHoles(holes: number[], samples: number, size: number, durationS: number | null): string {
  const share = Math.round((holes.length / Math.max(1, samples)) * 100);
  const where = durationS ? ` (${span((holes[0]! / size) * durationS, (holes[holes.length - 1]! / size) * durationS)})` : '';
  return (
    `About ${share < 1 ? 'a small part' : `${share}%`} of the file is blank: zero bytes where the video should be${where}. ` +
    'That is usually a download or copy that didn’t finish. Replace the file.'
  );
}

// ── Pictures ────────────────────────────────────────────────────────────

/** Where to take a frame: once a minute (from 30 s in), or spread out to MAX_FRAMES. */
export function frameTimes(durationS: number): number[] {
  if (!(durationS > 0)) return [];
  if (durationS < 60) return [durationS / 2];
  const n = Math.min(MAX_FRAMES, Math.floor(durationS / 60));
  const step = durationS / n;
  return Array.from({ length: n }, (_, i) => Math.round((i + 0.5) * step * 10) / 10);
}

/** A grey frame that is black: nothing brighter than deep shadow anywhere in it. */
export function isBlack(gray: Buffer): boolean {
  let sum = 0;
  let max = 0;
  for (const v of gray) {
    sum += v;
    if (v > max) max = v;
  }
  return max <= 40 && sum / gray.length <= 24;
}

type Sample = 'ok' | 'black' | 'failed';

/** What a minute-by-minute look at the picture says about the file. */
export function judgeFrames(samples: Sample[], times: number[]): FileCheckResult {
  const n = samples.length;
  if (!n) return { state: 'ok', detail: null };
  const failed = samples.filter((s) => s === 'failed').length;
  const black = samples.filter((s) => s === 'black').length;
  if (failed === n) return { state: 'undecodable', detail: `None of the ${n} pictures opex took from it (one a minute) could be decoded. The video is damaged or in a form ffmpeg can’t read.` };
  if (n >= 3 && black + failed === n) {
    return black >= failed
      ? { state: 'black', detail: `Every picture opex took from it (one a minute, ${n} in all) is black. The video track may be empty or damaged.` }
      : { state: 'undecodable', detail: `Of the ${n} pictures opex took from it (one a minute), ${failed} couldn’t be decoded and the rest are black.` };
  }
  // The longest stretch of bad minutes in a row.
  let best = { from: 0, len: 0 };
  for (let i = 0, run = 0; i < n; i++) {
    run = samples[i] === 'ok' ? 0 : run + 1;
    if (run > best.len) best = { from: i - run + 1, len: run };
  }
  if (best.len >= BAD_RUN) {
    const part = samples.slice(best.from, best.from + best.len);
    const fails = part.filter((s) => s === 'failed').length;
    const where = span(times[best.from]!, times[best.from + best.len - 1]!);
    return fails * 2 >= part.length
      ? { state: 'undecodable', detail: `The picture can’t be decoded ${where}. That part of the file is damaged.` }
      : { state: 'black', detail: `The picture is black ${where}. That part of the file may be damaged or missing.` };
  }
  if (failed >= Math.max(3, n / 4)) {
    const first = samples.indexOf('failed');
    return { state: 'undecodable', detail: `${failed} of ${n} pictures opex took from it (one a minute) couldn’t be decoded, the first ${span(times[first]!, times[first]!)}.` };
  }
  return { state: 'ok', detail: null };
}

/**
 * One frame near `t` (the keyframe at or before it: only keyframes are decoded, so a seek costs one
 * frame's decoding, not a whole group of pictures), as a tiny grey image; null when it can't be
 * decoded. Always on the CPU.
 */
export function grabFrame(ffmpeg: string, input: string, streamIdx: number, t: number, signal: AbortSignal): Promise<Buffer | null> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(null);
    const args = ['-hide_banner', '-v', 'error', '-nostdin', '-skip_frame', 'nokey', '-noaccurate_seek', '-ss', String(t), '-i', input, '-map', `0:${streamIdx}`, '-frames:v', '1', '-vf', `scale=${FRAME_W}:${FRAME_H},format=gray`, '-f', 'rawvideo', 'pipe:1'];
    const p = spawn(ffmpeg, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    const chunks: Buffer[] = [];
    const stop = () => p.kill();
    const timer = setTimeout(stop, 30_000);
    signal.addEventListener('abort', stop, { once: true });
    p.stdout.on('data', (c: Buffer) => chunks.push(c));
    p.on('error', () => resolve(null));
    p.on('close', (code) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      const out = Buffer.concat(chunks);
      resolve(code === 0 && out.length === FRAME_W * FRAME_H ? out : null);
    });
  });
}

// ── One file ────────────────────────────────────────────────────────────

const OPEN_ERRORS: Record<string, string> = {
  EACCES: 'opex isn’t allowed to read it (permissions).',
  EPERM: 'opex isn’t allowed to read it (permissions).',
  EBUSY: 'another program has it locked.',
  ENOENT: 'it isn’t there any more.',
  EIO: 'the drive gave a read error. The drive itself may be failing.',
};

export interface CheckInput {
  path: string;
  size: number;
  durationS: number | null;
  videoIdx: number | null;
}

export async function checkFile(ffmpeg: string, f: CheckInput, signal: AbortSignal, busy: () => boolean = () => false): Promise<FileCheckResult | null> {
  let fd: number;
  try {
    fd = fs.openSync(f.path, 'r');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? '';
    return { state: 'unreadable', detail: `The file can’t be opened: ${OPEN_ERRORS[code] ?? (err as Error).message}` };
  }
  try {
    const size = fs.fstatSync(fd).size;
    if (size === 0) return { state: 'unreadable', detail: 'The file is empty (0 bytes).' };
    // As many byte samples as frames (one a minute), at least 32.
    const samples = Math.max(32, Math.min(MAX_FRAMES, Math.floor((f.durationS ?? 0) / 60)));
    let holes: number[];
    try {
      holes = findHoles(fd, size, samples);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      return { state: 'unreadable', detail: `Part of the file can’t be read: ${OPEN_ERRORS[code] ?? (err as Error).message}` };
    }
    // Two or more: one zero sample on its own could still be padding in an unusual file.
    if (holes.length >= 2) return { state: 'holes', detail: describeHoles(holes, samples, size, f.durationS) };
  } finally {
    fs.closeSync(fd);
  }
  if (f.videoIdx == null || !f.durationS) return { state: 'ok', detail: null };
  const times = frameTimes(f.durationS);
  const seen: Sample[] = [];
  for (const t of times) {
    // Stopped, or someone started watching: leave this file for later (null = not checked).
    if (signal.aborted || busy()) return null;
    const g = await grabFrame(ffmpeg, f.path, f.videoIdx, t, signal);
    seen.push(!g ? 'failed' : isBlack(g) ? 'black' : 'ok');
  }
  if (signal.aborted) return null;
  return judgeFrames(seen, times);
}

// ── The job ─────────────────────────────────────────────────────────────

interface Candidate extends CheckInput {
  id: number;
}

/** Files still to check: read fine when added, not missing, not checked at this size. */
export function filesToCheck(ctx: Ctx, limit: number): Candidate[] {
  return ctx.db.$client
    .prepare(
      `SELECT f.id, f.path, f.size, f.duration AS durationS,
              (SELECT s.idx FROM media_streams s WHERE s.file_id = f.id AND s.type = 'video' ORDER BY s.is_default DESC, s.idx LIMIT 1) AS videoIdx
         FROM media_files f LEFT JOIN file_checks c ON c.file_id = f.id
        WHERE f.missing_since IS NULL AND f.probe_state = 'done' AND f.item_id IS NOT NULL
          AND (c.file_id IS NULL OR c.size != f.size)
        ORDER BY f.id LIMIT ?`,
    )
    .all(limit) as Candidate[];
}

export function registerFileCheck(ctx: Ctx): void {
  ctx.jobs.register(FILE_CHECK_JOB, (_p, jc) => runFileCheck(ctx, jc), { concurrency: 1, maxAttempts: 1 });
}

/** Queue a run if "Check files" is on (it finds its own work). */
export function queueFileCheck(ctx: Ctx, delayMs = 0): void {
  if (!ctx.settings.get().fileCheck) return;
  ctx.jobs.enqueue(FILE_CHECK_JOB, {}, { dedupeKey: FILE_CHECK_JOB, priority: -10, ...(delayMs ? { delayMs } : {}) });
}

/** Look at one file again (a Needs attention row's Check again). */
export function recheckFile(ctx: Ctx, fileId: number): boolean {
  const gone = ctx.db.$client.prepare('DELETE FROM file_checks WHERE file_id = ?').run(fileId).changes > 0;
  if (gone) ctx.jobs.enqueue(FILE_CHECK_JOB, {}, { dedupeKey: FILE_CHECK_JOB, priority: -10 });
  return gone;
}

function record(ctx: Ctx, fileId: number, size: number, r: FileCheckResult): void {
  const values = { state: r.state, detail: r.detail, size, checkedAt: new Date().toISOString() };
  ctx.db.insert(fileChecks).values({ fileId, ...values }).onConflictDoUpdate({ target: fileChecks.fileId, set: values }).run();
}

const busy = (ctx: Ctx) => ctx.playback.isBusy();

async function runFileCheck(ctx: Ctx, jc: JobContext): Promise<void> {
  if (!ctx.settings.get().fileCheck) return;
  if (busy(ctx)) return jc.deferUntil(new Date(Date.now() + 5 * 60_000), 'Waiting until nobody is watching');
  const todo = filesToCheck(ctx, BATCH);
  let found = 0;
  for (let i = 0; i < todo.length; i++) {
    const f = todo[i]!;
    const r = await checkFile(ctx.config.ffmpegPath, f, jc.signal, () => busy(ctx));
    if (jc.signal.aborted) return;
    if (!r) return jc.deferUntil(new Date(Date.now() + 5 * 60_000), 'Waiting until nobody is watching');
    if (r.state !== 'ok') found++;
    record(ctx, f.id, f.size, r);
    jc.progress((i + 1) / todo.length);
  }
  if (found) jc.log.info({ checked: todo.length, found }, 'files that look damaged');
  if (todo.length === BATCH) jc.deferUntil(new Date(Date.now() + 10_000), 'More files to check');
}

/** Damaged files for Needs attention. */
export function damagedFiles(ctx: Ctx): { fileId: number; itemId: number; path: string; detail: string }[] {
  return ctx.db.$client
    .prepare(
      `SELECT f.id AS fileId, f.item_id AS itemId, f.path, c.detail
         FROM file_checks c JOIN media_files f ON f.id = c.file_id
        WHERE c.state != 'ok' AND c.size = f.size AND f.missing_since IS NULL AND f.item_id IS NOT NULL
        ORDER BY f.path LIMIT 500`,
    )
    .all() as { fileId: number; itemId: number; path: string; detail: string }[];
}
