/**
 * Intro (opening titles) and TV end-credits detection.
 *
 * 1. Chapters: a chapter called "Intro", "Opening", "OP", "Opening Credits", "Title
 *    Sequence" or "Main Title" near the start wins.
 * 2. Prints (prints.ts): each episode's start and end are read once, for an audio fingerprint
 *    and a hash of two frames a second. Neighbouring episodes are compared: a stretch of sound
 *    (a theme tune, 15 s – 2.5 min) or picture (a title card, from 4 s) that several of them
 *    share is the intro; one in the last minutes is where the credits start (printMatch.ts has
 *    the rules).
 * 3. By hand: a marker set on the review page is kept, and can be looked for in the other
 *    episodes ("template"). Neither is replaced by automatic detection.
 *
 * Results live on media_files.intro ({start, end, source}) and media_files.credits;
 * intro_checked_at marks a file as done (with or without an intro).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { and, eq, inArray } from 'drizzle-orm';
import type { Ctx } from '../context';
import { episodePrints, items, libraries, mediaFiles, mediaStreams, type IntroMarker, type MarkerSource } from '../db/schema';
import { lowPriority } from './background';
import { isInsideRoots } from './paths';
import { audioStretches, AUDIO_MIN_S, groupCandidates, MAX_MARKER_S, pickCredits, pickIntro, sharedWith, type Candidate } from './printMatch';
import { loadPrints, partSpan, POINT_S, readPrints, savePrints, type PrintPart, type Prints } from './prints';

export { POINT_S };

export interface IntroRange {
  start: number;
  end: number;
}

export const MIN_INTRO_S = AUDIO_MIN_S;
export const MAX_INTRO_S = MAX_MARKER_S;
/** Fingerprint at most this much of each episode (intros sit in the first part). */
export const SCAN_LIMIT_S = 600;

/** Markers automatic detection never replaces. */
export const KEPT_SOURCES: MarkerSource[] = ['chapter', 'manual', 'template'];

const CHAPTER_RE = /^\s*(intro(duction)?|opening( credits| titles| theme)?|op|title sequence|main titles?|theme song)\s*$/i;

export function introFromChapters(chapters: { start: number; end: number; title: string | null }[] | null | undefined): IntroRange | null {
  for (const c of chapters ?? []) {
    if (!c.title || !CHAPTER_RE.test(c.title)) continue;
    const len = c.end - c.start;
    if (c.start < 20 * 60 && len >= 5 && len <= 5 * 60) return { start: c.start, end: c.end };
  }
  return null;
}

/** Longest stretch of sound two fingerprints share (15 s – 2.5 min), or null. */
export function sharedSegment(a: Uint32Array, b: Uint32Array): { a: IntroRange; b: IntroRange } | null {
  return audioStretches(a, b, MIN_INTRO_S, MAX_INTRO_S)[0] ?? null;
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
  season: number;
  chapters: { start: number; end: number; title: string | null }[] | null;
  intro: IntroMarker | null;
  creditsSource: MarkerSource | null;
  hasAudio: boolean;
  hasVideo: boolean;
}

/** Seasons with episode files never checked for an intro, or never read for prints. */
export function seasonsNeedingIntro(ctx: Ctx): number[] {
  const rows = ctx.db.$client
    .prepare(
      `SELECT DISTINCT e.parent_id AS id FROM media_files f JOIN items e ON e.id = f.item_id
       WHERE e.kind = 'episode' AND e.parent_id IS NOT NULL AND f.probe_state = 'done' AND f.missing_since IS NULL
         AND (f.intro_checked_at IS NULL OR NOT EXISTS (SELECT 1 FROM episode_prints p WHERE p.file_id = f.id AND p.part = 'head'))`,
    )
    .all() as { id: number }[];
  return rows.map((r) => r.id);
}

/** Episode files of a show (or one season of it), in viewing order. */
function episodeFiles(ctx: Ctx, where: { showId: number } | { seasonId: number }): EpisodeFile[] {
  const rows = ctx.db.$client
    .prepare(
      `SELECT f.id, f.path, f.duration, f.chapters, f.intro, f.credits, e.season_number AS season, e.library_id AS libraryId FROM media_files f
       JOIN items e ON e.id = f.item_id
       WHERE ${'showId' in where ? 'e.show_id' : 'e.parent_id'} = ? AND e.kind = 'episode' AND f.probe_state = 'done'
         AND f.missing_since IS NULL AND f.duration > 0
       ORDER BY e.season_number, e.episode_number, f.id`,
    )
    .all('showId' in where ? where.showId : where.seasonId) as {
    id: number;
    path: string;
    duration: number;
    chapters: string | null;
    intro: string | null;
    credits: string | null;
    season: number | null;
    libraryId: number;
  }[];
  if (!rows.length) return [];
  const lib = ctx.db.select({ paths: libraries.paths }).from(libraries).where(eq(libraries.id, rows[0]!.libraryId)).get();
  const streams = ctx.db
    .select({ fileId: mediaStreams.fileId, type: mediaStreams.type })
    .from(mediaStreams)
    .where(inArray(mediaStreams.fileId, rows.map((r) => r.id)))
    .all();
  const kinds = new Map<number, Set<string>>();
  for (const s of streams) (kinds.get(s.fileId) ?? kinds.set(s.fileId, new Set()).get(s.fileId)!).add(s.type);
  return rows
    .filter((r) => lib && isInsideRoots(lib.paths, r.path))
    .map((r) => ({
      id: r.id,
      path: r.path,
      duration: r.duration,
      season: r.season ?? 0,
      chapters: r.chapters ? (JSON.parse(r.chapters) as EpisodeFile['chapters']) : null,
      intro: r.intro ? (JSON.parse(r.intro) as IntroMarker) : null,
      creditsSource: r.credits ? ((JSON.parse(r.credits) as { source: MarkerSource }).source ?? null) : null,
      hasAudio: kinds.get(r.id)?.has('audio') ?? false,
      hasVideo: kinds.get(r.id)?.has('video') ?? false,
    }));
}

const round = (s: number) => Math.round(s * 10) / 10;

/** Read and store an episode's prints if they aren't stored yet. False if the file can't be read now. */
async function ensurePrints(ctx: Ctx, e: EpisodeFile, signal: AbortSignal): Promise<boolean> {
  const have = new Set(
    ctx.db
      .select({ part: episodePrints.part })
      .from(episodePrints)
      .where(eq(episodePrints.fileId, e.id))
      .all()
      .map((r) => r.part),
  );
  if (have.has('head') && have.has('tail')) return true;
  if (!fs.existsSync(e.path)) return false;
  for (const part of ['head', 'tail'] as PrintPart[]) {
    if (have.has(part)) continue;
    const span = partSpan(part, e.duration);
    const p = await readPrints(ctx.config.ffmpegPath, e.path, span, { audio: e.hasAudio, video: e.hasVideo }, signal).catch((err: unknown) => {
      if (signal.aborted) throw err;
      ctx.log.debug({ fileId: e.id, part, err: (err as Error).message }, 'prints failed');
      // Stored empty: a broken file isn't read again on every check.
      return { startS: span.fromS, audio: null, video: null } satisfies Prints;
    });
    savePrints(ctx, e.id, part, p);
  }
  return true;
}

/** The nearest episodes to compare with: two either side in the season, then others of the show. */
export function neighbours(eps: EpisodeFile[], i: number, want = 4): number[] {
  const e = eps[i]!;
  const near = [i + 1, i - 1, i + 2, i - 2].filter((k) => k >= 0 && k < eps.length && eps[k]!.season === e.season);
  if (near.length < 2) {
    for (const k of [i + 1, i - 1, i + 2, i - 2, i + 3, i - 3]) {
      if (k >= 0 && k < eps.length && !near.includes(k)) near.push(k);
      if (near.length >= Math.min(want, 2)) break;
    }
  }
  return near.slice(0, want);
}

type PrintsOf = (fileId: number, part: PrintPart) => Prints | null;

/** Episode `i`'s intro from its head prints and its neighbours', or null. */
export function introFromPrints(eps: EpisodeFile[], i: number, prints: PrintsOf): IntroMarker | null {
  const e = eps[i]!;
  const mine = prints(e.id, 'head');
  if (!mine) return null;
  const cands: Candidate[] = [];
  for (const k of neighbours(eps, i)) {
    const theirs = prints(eps[k]!.id, 'head');
    if (theirs) cands.push(...sharedWith(mine, theirs, k));
  }
  const best = pickIntro(groupCandidates(cands).filter((f) => f.end <= e.duration / 2));
  return best ? { start: round(best.start), end: round(best.end), source: best.source } : null;
}

/** Where episode `i`'s end credits start, from its tail prints and its neighbours', or null. */
export function creditsFromPrints(eps: EpisodeFile[], i: number, prints: PrintsOf): { start: number; source: MarkerSource } | null {
  const mine = prints(eps[i]!.id, 'tail');
  if (!mine) return null;
  const cands: Candidate[] = [];
  for (const k of neighbours(eps, i)) {
    const theirs = prints(eps[k]!.id, 'tail');
    // Credits picture is mostly text that changes per episode: ask for a longer shared stretch.
    if (theirs) cands.push(...sharedWith(mine, theirs, k, { videoMinS: 8, skipIdents: false }));
  }
  const best = pickCredits(groupCandidates(cands));
  return best ? { start: round(best.start), source: best.source } : null;
}

/** Intro and credits for each episode of `eps` (indices in `which`) from stored prints. Returns intros found. */
function detectFromPrints(ctx: Ctx, eps: EpisodeFile[], which: Set<number>): number {
  const cache = new Map<string, Prints | null>();
  const prints = (id: number, part: PrintPart) => {
    const k = `${id}:${part}`;
    if (!cache.has(k)) cache.set(k, loadPrints(ctx, id, part) ?? null);
    return cache.get(k)!;
  };
  const now = new Date().toISOString();
  let found = 0;
  for (let i = 0; i < eps.length; i++) {
    const e = eps[i]!;
    if (!which.has(e.id)) continue;
    const set: Partial<typeof mediaFiles.$inferInsert> = { introCheckedAt: now };
    if (!e.intro || !KEPT_SOURCES.includes(e.intro.source)) {
      const ch = introFromChapters(e.chapters);
      set.intro = ch ? { start: round(ch.start), end: round(ch.end), source: 'chapter' } : introFromPrints(eps, i, prints);
    }
    if (hasIntroAfter(set, e)) found++;
    if (!e.creditsSource || !KEPT_SOURCES.includes(e.creditsSource)) {
      const c = creditsFromPrints(eps, i, prints);
      set.credits = c ? { start: c.start, scenes: [], source: c.source } : null;
      set.creditsCheckedAt = now;
    }
    ctx.db.update(mediaFiles).set(set).where(eq(mediaFiles.id, e.id)).run();
  }
  return found;
}

/** Whether the episode ends up with an intro after `set` is applied. */
function hasIntroAfter(set: Partial<typeof mediaFiles.$inferInsert>, e: EpisodeFile): boolean {
  return set.intro !== undefined ? set.intro !== null : e.intro !== null;
}

/**
 * Job: read prints for every episode of a season that doesn't have them yet, then find the
 * intro and credits of each episode not marked by hand (or by chapters).
 */
export async function detectSeasonIntros(ctx: Ctx, seasonId: number, signal: AbortSignal, progress?: (p: number) => void): Promise<number> {
  const season = ctx.db.select().from(items).where(and(eq(items.id, seasonId), eq(items.kind, 'season'))).get();
  if (!season?.showId) return 0;
  // The whole show, so a season of one or two episodes can compare with the next season.
  const eps = episodeFiles(ctx, { showId: season.showId });
  const mine = eps.filter((e) => e.season === (season.seasonNumber ?? 0));
  let done = 0;
  for (const e of mine) {
    signal.throwIfAborted();
    await ensurePrints(ctx, e, signal);
    progress?.((0.95 * ++done) / mine.length);
  }
  const found = detectFromPrints(ctx, eps, new Set(mine.map((e) => e.id)));
  progress?.(1);
  return found;
}

/** Re-run detection for a show from stored prints (no files read), e.g. after a hand-set marker. */
export function redetectShow(ctx: Ctx, showId: number): number {
  const eps = episodeFiles(ctx, { showId });
  return detectFromPrints(ctx, eps, new Set(eps.map((e) => e.id)));
}

export { episodeFiles, type EpisodeFile };
