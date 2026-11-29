/**
 * Intro (opening titles) detection for TV episodes.
 *
 * 1. Chapters: a chapter called "Intro", "Opening", "OP", "Opening Credits", "Title
 *    Sequence" or "Main Title" near the start wins.
 * 2. Audio: Chromaprint fingerprints of the first part of neighbouring episodes in a
 *    season are compared; the longest stretch of audio they share (15 s – 2.5 min) is the
 *    intro. A theme tune repeats from episode to episode, the rest of the episode doesn't.
 *
 * Results live on media_files.intro ({start, end, source}); intro_checked_at marks a file
 * as done (with or without an intro) so the backlog only runs once.
 */
import { spawn } from 'node:child_process';
import { lowPriority } from './background';
import fs from 'node:fs';
import { and, eq } from 'drizzle-orm';
import type { Ctx } from '../context';
import { items, libraries, mediaFiles, mediaStreams } from '../db/schema';
import { isInsideRoots } from './paths';

export interface IntroRange {
  start: number;
  end: number;
}

/** Seconds per Chromaprint fingerprint point (4096-sample frames, 2/3 overlap, 11025 Hz). */
export const POINT_S = 4096 / 11025 / 3;
export const MIN_INTRO_S = 15;
export const MAX_INTRO_S = 150;
/** Fingerprint at most this much of each episode (intros sit in the first part). */
export const SCAN_LIMIT_S = 600;
/** Two points "match" when their 32-bit values differ in at most this many bits. */
const MAX_BIT_DIFF = 6;
/** Gaps up to this long inside a shared stretch are bridged (a sound effect over the theme). */
const MAX_GAP_S = 3.5;
/** A matching point must sit in a window (this wide) where at least MIN_DENSITY of points match. */
const WINDOW_S = 2;
const MIN_DENSITY = 0.6;

const CHAPTER_RE = /^\s*(intro(duction)?|opening( credits| titles| theme)?|op|title sequence|main titles?|theme song)\s*$/i;

export function introFromChapters(chapters: { start: number; end: number; title: string | null }[] | null | undefined): IntroRange | null {
  for (const c of chapters ?? []) {
    if (!c.title || !CHAPTER_RE.test(c.title)) continue;
    const len = c.end - c.start;
    if (c.start < 20 * 60 && len >= 5 && len <= 5 * 60) return { start: c.start, end: c.end };
  }
  return null;
}

function popcount(n: number): number {
  n -= (n >>> 1) & 0x55555555;
  n = (n & 0x33333333) + ((n >>> 2) & 0x33333333);
  return (((n + (n >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/**
 * Longest stretch shared by two fingerprints. Candidate alignments come from exact value
 * hits (an inverted index of `b`); each is scored by walking the overlap and keeping the
 * longest run of near-identical points (gaps up to MAX_GAP_S bridged).
 */
export function sharedSegment(a: Uint32Array, b: Uint32Array): { a: IntroRange; b: IntroRange } | null {
  if (a.length < 10 || b.length < 10) return null;
  const index = new Map<number, number[]>();
  for (let j = 0; j < b.length; j++) {
    const list = index.get(b[j]!);
    if (list) {
      if (list.length < 8) list.push(j);
    } else index.set(b[j]!, [j]);
  }
  const votes = new Map<number, number>();
  for (let i = 0; i < a.length; i++) {
    const hits = index.get(a[i]!);
    if (!hits) continue;
    for (const j of hits) votes.set(i - j, (votes.get(i - j) ?? 0) + 1);
  }
  const shifts = [...votes.entries()]
    .filter(([, n]) => n >= 2)
    .sort((x, y) => y[1] - x[1])
    .slice(0, 50)
    .map(([s]) => s);
  const maxGap = Math.round(MAX_GAP_S / POINT_S);
  const half = Math.round(WINDOW_S / POINT_S / 2);
  let best: { start: number; end: number; shift: number } | null = null;
  for (const shift of shifts) {
    const from = Math.max(0, shift);
    const to = Math.min(a.length, b.length + shift);
    if (to - from < 2) continue;
    // Prefix sums of near-identical points: a point only counts inside a dense stretch, so
    // the odd chance match in unrelated audio can't chain a run together.
    const sums = new Int32Array(to - from + 1);
    for (let i = from; i < to; i++) sums[i - from + 1] = sums[i - from]! + (popcount((a[i]! ^ b[i - shift]!) >>> 0) <= MAX_BIT_DIFF ? 1 : 0);
    const isHit = (i: number) => sums[i - from + 1]! - sums[i - from]! === 1;
    let runStart = -1;
    let lastHit = -1;
    for (let i = from; i < to; i++) {
      if (!isHit(i)) continue;
      const lo = Math.max(from, i - half);
      const hi = Math.min(to - 1, i + half);
      if (sums[hi - from + 1]! - sums[lo - from]! < MIN_DENSITY * (hi - lo + 1)) continue;
      if (runStart < 0 || i - lastHit > maxGap) runStart = i;
      lastHit = i;
      if (!best || lastHit - runStart > best.end - best.start) best = { start: runStart, end: lastHit, shift };
    }
  }
  if (!best) return null;
  const len = (best.end - best.start + 1) * POINT_S;
  if (len < MIN_INTRO_S || len > MAX_INTRO_S) return null;
  const aStart = best.start * POINT_S;
  const bStart = (best.start - best.shift) * POINT_S;
  return { a: { start: aStart, end: aStart + len }, b: { start: bStart, end: bStart + len } };
}

/** Raw Chromaprint fingerprint of the first `seconds` of a file's first audio track. */
export function fingerprint(ffmpeg: string, file: string, seconds: number, signal: AbortSignal, timeoutMs = 180_000): Promise<Uint32Array> {
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-t', String(Math.ceil(seconds)), '-i', file, '-map', '0:a:0', '-vn', '-sn', '-dn', '-ac', '2', '-f', 'chromaprint', '-fp_format', 'raw', '-'];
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
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      if (code !== 0) return reject(new Error(signal.aborted ? 'aborted' : err.trim().split('\n').pop() || `ffmpeg exited with ${code}`));
      const buf = Buffer.concat(chunks);
      const out = new Uint32Array(Math.floor(buf.length / 4));
      for (let i = 0; i < out.length; i++) out[i] = buf.readUInt32LE(i * 4);
      resolve(out);
    });
  });
}

interface EpisodeFile {
  id: number;
  path: string;
  duration: number;
  chapters: { start: number; end: number; title: string | null }[] | null;
  checked: boolean;
}

/** Seasons that still have episode files without an intro check. */
export function seasonsNeedingIntro(ctx: Ctx): number[] {
  const rows = ctx.db.$client
    .prepare(
      `SELECT DISTINCT e.parent_id AS id FROM media_files f JOIN items e ON e.id = f.item_id
       WHERE e.kind = 'episode' AND e.parent_id IS NOT NULL AND f.probe_state = 'done'
         AND f.missing_since IS NULL AND f.intro_checked_at IS NULL`,
    )
    .all() as { id: number }[];
  return rows.map((r) => r.id);
}

/** Job: find intros for every unchecked episode file in a season. */
export async function detectSeasonIntros(ctx: Ctx, seasonId: number, signal: AbortSignal, progress?: (p: number) => void): Promise<number> {
  const season = ctx.db.select().from(items).where(and(eq(items.id, seasonId), eq(items.kind, 'season'))).get();
  if (!season) return 0;
  const lib = ctx.db.select().from(libraries).where(eq(libraries.id, season.libraryId)).get();
  if (!lib) return 0;
  const rows = ctx.db.$client
    .prepare(
      `SELECT f.id, f.path, f.duration, f.chapters, f.intro_checked_at AS checkedAt FROM media_files f
       JOIN items e ON e.id = f.item_id
       WHERE e.parent_id = ? AND e.kind = 'episode' AND f.probe_state = 'done' AND f.missing_since IS NULL AND f.duration > 0
       ORDER BY e.episode_number, f.id`,
    )
    .all(seasonId) as { id: number; path: string; duration: number; chapters: string | null; checkedAt: string | null }[];
  const hasAudio = new Set(
    ctx.db
      .select({ fileId: mediaStreams.fileId })
      .from(mediaStreams)
      .where(eq(mediaStreams.type, 'audio'))
      .all()
      .map((r) => r.fileId),
  );
  const eps: EpisodeFile[] = rows
    .filter((r) => hasAudio.has(r.id) && isInsideRoots(lib.paths, r.path))
    .map((r) => ({ id: r.id, path: r.path, duration: r.duration, chapters: r.chapters ? (JSON.parse(r.chapters) as EpisodeFile['chapters']) : null, checked: r.checkedAt !== null }));
  const now = () => new Date().toISOString();
  const save = (id: number, intro: (IntroRange & { source: 'chapter' | 'audio' }) | null) => {
    ctx.db
      .update(mediaFiles)
      .set({ intro: intro ? { start: Math.round(intro.start * 10) / 10, end: Math.round(intro.end * 10) / 10, source: intro.source } : null, introCheckedAt: now() })
      .where(eq(mediaFiles.id, id))
      .run();
  };

  const pending = new Set<number>();
  for (const e of eps) {
    if (e.checked) continue;
    const ch = introFromChapters(e.chapters);
    if (ch) save(e.id, { ...ch, source: 'chapter' });
    else pending.add(e.id);
  }
  if (!pending.size) return 0;

  const prints = new Map<number, Uint32Array | null>();
  const printOf = async (e: EpisodeFile): Promise<Uint32Array | null> => {
    if (prints.has(e.id)) return prints.get(e.id)!;
    let fp: Uint32Array | null = null;
    if (fs.existsSync(e.path)) {
      fp = await fingerprint(ctx.config.ffmpegPath, e.path, Math.min(SCAN_LIMIT_S, e.duration / 3), signal).catch((err: unknown) => {
        if (signal.aborted) throw err;
        ctx.log.debug({ fileId: e.id, err: (err as Error).message }, 'fingerprint failed');
        return null;
      });
    }
    prints.set(e.id, fp);
    return fp;
  };
  const valid = (r: IntroRange, e: EpisodeFile) => r.end <= e.duration / 2;

  let found = 0;
  let done = 0;
  const total = pending.size;
  for (let i = 0; i < eps.length; i++) {
    const e = eps[i]!;
    if (!pending.has(e.id)) continue;
    let result: IntroRange | null = null;
    // Nearest neighbours first: the next episode, the previous one, then two away.
    for (const k of [i + 1, i - 1, i + 2, i - 2]) {
      const other = eps[k];
      if (!other || other.id === e.id) continue;
      const fa = await printOf(e);
      if (!fa) break;
      const fb = await printOf(other);
      if (!fb) continue;
      const seg = sharedSegment(fa, fb);
      if (!seg || !valid(seg.a, e)) continue;
      result = seg.a;
      if (pending.has(other.id) && valid(seg.b, other)) {
        save(other.id, { ...seg.b, source: 'audio' });
        pending.delete(other.id);
        found++;
        done++;
      }
      break;
    }
    save(e.id, result ? { ...result, source: 'audio' } : null);
    if (result) found++;
    pending.delete(e.id);
    done++;
    progress?.(Math.min(1, done / total));
    // Free fingerprints that no later episode will compare against.
    const old = eps[i - 2];
    if (old) prints.delete(old.id);
  }
  return found;
}

