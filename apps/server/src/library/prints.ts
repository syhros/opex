/**
 * Episode prints: what intro and credits detection compares between episodes, read once per
 * file and kept in episode_prints so re-checks, new episodes and hand-set markers never read the
 * media drive again.
 *
 * Two parts per episode: the head (the first 10 minutes, or a third of a short episode) and the
 * tail (the last 5 minutes, or a quarter). For each, one ffmpeg pass reads:
 * - audio: a raw Chromaprint fingerprint (a 32-bit value every ~0.124 s), and
 * - picture: a 64-bit difference hash of each frame, two frames a second. The frame is shrunk to
 *   9×8 grey pixels and each bit says whether a pixel is brighter than its right-hand neighbour,
 *   so the same shot gives nearly the same hash whatever the encode. A frame with no detail (a
 *   black or one-colour screen) is stored as 0 and never counts as a match.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import type { Ctx } from '../context';
import { episodePrints } from '../db/schema';
import { lowPriority } from './background';
import { guardedInput } from '../playback/inputGuard';

/** Seconds per Chromaprint fingerprint point (4096-sample frames, 2/3 overlap, 11025 Hz). */
export const POINT_S = 4096 / 11025 / 3;
/** Frame hashes per second. */
export const VIDEO_FPS = 2;
export const VIDEO_STEP_S = 1 / VIDEO_FPS;
const HEAD_MAX_S = 600;
const TAIL_MAX_S = 300;
/** A frame whose brightest and darkest of the 9×8 pixels differ by less than this has no detail. */
const FLAT_RANGE = 12;

export type PrintPart = 'head' | 'tail';

export interface Prints {
  /** Where the part starts in the file (s). */
  startS: number;
  audio: Uint32Array | null;
  video: BigUint64Array | null;
}

/** The stretch of the file each part covers. */
export function partSpan(part: PrintPart, durationS: number): { fromS: number; durS: number } {
  if (part === 'head') return { fromS: 0, durS: Math.min(HEAD_MAX_S, durationS / 3) };
  const durS = Math.min(TAIL_MAX_S, durationS / 4);
  return { fromS: Math.max(0, durationS - durS), durS };
}

/** dHash of each 9×8 grey frame in `raw` (72 bytes a frame); 0 for a frame with no detail. */
export function frameHashes(raw: Uint8Array): BigUint64Array {
  const n = Math.floor(raw.length / 72);
  const out = new BigUint64Array(n);
  for (let f = 0; f < n; f++) {
    const o = f * 72;
    let hi = 0;
    let lo = 0;
    let min = 255;
    let max = 0;
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 9; x++) {
        const v = raw[o + y * 9 + x]!;
        if (v < min) min = v;
        if (v > max) max = v;
      }
      for (let x = 0; x < 8; x++) {
        const bit = raw[o + y * 9 + x]! > raw[o + y * 9 + x + 1]! ? 1 : 0;
        const i = y * 8 + x;
        if (i < 32) hi = ((hi << 1) | bit) >>> 0;
        else lo = ((lo << 1) | bit) >>> 0;
      }
    }
    out[f] = max - min < FLAT_RANGE ? 0n : (BigInt(hi) << 32n) | BigInt(lo);
  }
  return out;
}

/** Read one part of a file: one ffmpeg pass for both the fingerprint and the frame hashes. */
export function readPrints(
  ffmpeg: string,
  file: string,
  span: { fromS: number; durS: number },
  has: { audio: boolean; video: boolean },
  signal: AbortSignal,
  timeoutMs = 600_000,
): Promise<Prints> {
  const fpFile = path.join(os.tmpdir(), `opex-fp-${process.pid}-${Math.random().toString(36).slice(2)}.raw`);
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y'];
  // Deblocking makes no difference at 9×8 pixels and is a good part of decoding.
  if (has.video) args.push('-skip_loop_filter:v', 'all');
  if (span.fromS > 0) args.push('-ss', span.fromS.toFixed(3));
  args.push('-t', span.durS.toFixed(3), ...guardedInput(file));
  if (has.audio) args.push('-map', '0:a:0', '-vn', '-sn', '-dn', '-ac', '2', '-f', 'chromaprint', '-fp_format', 'raw', fpFile);
  // Capital V: real video, not cover art.
  if (has.video) args.push('-map', '0:V:0', '-an', '-sn', '-dn', '-vf', `fps=${VIDEO_FPS},scale=9:8:flags=area,format=gray`, '-f', 'rawvideo', 'pipe:1');
  if (!has.audio && !has.video) return Promise.resolve({ startS: span.fromS, audio: null, video: null });
  return new Promise((resolve, reject) => {
    const child = lowPriority(spawn(ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }));
    const chunks: Buffer[] = [];
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    const onAbort = () => child.kill('SIGKILL');
    signal.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (b: Buffer) => chunks.push(b));
    child.stderr.on('data', (b: Buffer) => {
      if (err.length < 2000) err += b.toString('utf8');
    });
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      fs.rmSync(fpFile, { force: true });
    };
    child.on('error', (e) => {
      cleanup();
      reject(e);
    });
    child.on('close', (code) => {
      try {
        if (code !== 0) return reject(new Error(signal.aborted ? 'aborted' : err.trim().split('\n').pop() || `ffmpeg exited with ${code}`));
        let audio: Uint32Array | null = null;
        if (has.audio && fs.existsSync(fpFile)) {
          const buf = fs.readFileSync(fpFile);
          audio = new Uint32Array(Math.floor(buf.length / 4));
          for (let i = 0; i < audio.length; i++) audio[i] = buf.readUInt32LE(i * 4);
        }
        const video = has.video ? frameHashes(Buffer.concat(chunks)) : null;
        resolve({ startS: span.fromS, audio, video });
      } finally {
        cleanup();
      }
    });
  });
}

const toBuffer = (a: Uint32Array | BigUint64Array | null) => (a ? Buffer.from(a.buffer, a.byteOffset, a.byteLength) : null);
function fromBuffer<T extends Uint32Array | BigUint64Array>(b: Buffer | null, Kind: { new (buf: ArrayBuffer): T; BYTES_PER_ELEMENT: number }): T | null {
  if (!b || b.length < Kind.BYTES_PER_ELEMENT) return null;
  // Copy: the buffer from SQLite may not be aligned for the typed array.
  const ab = new ArrayBuffer(b.length - (b.length % Kind.BYTES_PER_ELEMENT));
  new Uint8Array(ab).set(b.subarray(0, ab.byteLength));
  return new Kind(ab);
}

export function savePrints(ctx: Ctx, fileId: number, part: PrintPart, p: Prints): void {
  const row = { fileId, part, startS: p.startS, audio: toBuffer(p.audio), video: toBuffer(p.video), createdAt: new Date().toISOString() };
  ctx.db
    .insert(episodePrints)
    .values(row)
    .onConflictDoUpdate({ target: [episodePrints.fileId, episodePrints.part], set: { startS: row.startS, audio: row.audio, video: row.video, createdAt: row.createdAt } })
    .run();
}

/** Stored prints of a part, or undefined if the file was never read (null fields: nothing usable). */
export function loadPrints(ctx: Ctx, fileId: number, part: PrintPart): Prints | undefined {
  const row = ctx.db
    .select()
    .from(episodePrints)
    .where(and(eq(episodePrints.fileId, fileId), eq(episodePrints.part, part)))
    .get();
  if (!row) return undefined;
  return { startS: row.startS, audio: fromBuffer(row.audio, Uint32Array), video: fromBuffer(row.video, BigUint64Array) };
}
