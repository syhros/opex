/**
 * Subtitle timing check: in the background, every subtitle file (downloaded or next to the video)
 * that has no timing yet is lined up with the speech at a third and two thirds of the way in.
 * When both samples agree on a real fix (a second or more, or a frame-rate speed), Needs
 * attention offers it with one click. Nothing is changed unasked: a near miss on a subtitle that
 * was right all along would be worse than leaving it. Embedded tracks aren't checked: they come
 * with the release and are almost always timed for it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import { isTextSubtitle } from '@opex/shared';
import type { Ctx } from '../context';
import { mediaFiles, mediaStreams, subtitleChecks, type MediaStream } from '../db/schema';
import { syncSubtitle, type SyncResult } from '../playback/subsync';
import type { JobContext } from './jobs';
import { agree } from './seriesSubtitleSync';
import { setTiming, subKey } from './subtitleTiming';

export const CHECK_JOB = 'subtitle-check';
/** Subtitles checked per job run; the job goes back in the queue while there are more. */
const BATCH = 20;
/** Smaller shifts aren't worth flagging (and are within auto sync's own error). */
export const DRIFT_MIN_S = 1;

export interface CheckOutcome {
  state: 'ok' | 'drift' | 'unsure' | 'mismatch' | 'partial';
  offsetS: number;
  speed: number;
}

const mean = (xs: number[]) => Math.round((xs.reduce((s, x) => s + x, 0) / xs.length) * 1000) / 1000;

/**
 * What the samples of one subtitle say (two, or three when the first two disagree). A fix is
 * offered only when two samples agree on it. Samples that all land within a second at normal
 * speed say it's fine even when they don't agree with each other closely (-0.3 s and +0.3 s):
 * there's nothing to fix either way.
 */
export function classify(...samples: (SyncResult | null)[]): CheckOutcome {
  const got = samples.filter((s): s is SyncResult => !!s);
  for (let i = 0; i < got.length; i++) {
    for (let j = i + 1; j < got.length; j++) {
      const a = got[i]!;
      const b = got[j]!;
      if (!agree(a, b)) continue;
      const offsetS = mean([a.offsetS, b.offsetS]);
      const speed = a.speed ?? 1;
      if (Math.abs(offsetS) < DRIFT_MIN_S && speed === 1) return { state: 'ok', offsetS, speed };
      return { state: 'drift', offsetS, speed };
    }
  }
  const matched = got.filter((s) => s.matched);
  if (matched.length >= 2 && matched.every((s) => (s.speed ?? 1) === 1 && Math.abs(s.offsetS) < DRIFT_MIN_S)) {
    return { state: 'ok', offsetS: mean(matched.map((s) => s.offsetS)), speed: 1 };
  }
  // Three looks, one clear, and all within half a second of each other near zero: the unclear
  // ones point the same way (FTWD S06E03: -0.16, -0.22, -0.10). Only ever "fine", never a fix.
  const timed = got.filter((s) => s.matched || s.reason === 'unclear');
  const offsets = timed.map((s) => s.offsetS);
  const spread = offsets.length ? Math.max(...offsets) - Math.min(...offsets) : 0;
  if (timed.length >= 3 && matched.length >= 1 && spread <= 0.5 && timed.every((s) => (s.speed ?? 1) === 1) && Math.abs(mean(offsets)) < DRIFT_MIN_S) {
    return { state: 'ok', offsetS: mean(offsets), speed: 1 };
  }
  // Three looks at speech that line up nowhere, each its own way: likely another episode or cut.
  if (timed.length >= 3 && matched.length <= 1 && spread > MISMATCH_SPREAD_S) return { state: 'mismatch', offsetS: 0, speed: 1 };
  return { state: 'unsure', offsetS: 0, speed: 1 };
}

/** Offsets this far apart across three looks don't describe one shift. */
const MISMATCH_SPREAD_S = 10;
/**
 * Lines a minute below which a file is too sparse to call a mismatch: FTWD S03E04 is mostly
 * wordless and in Spanish, with 2–5 English lines a minute; a normal episode has 10–15.
 */
export const MISMATCH_MIN_CUES_PER_MIN = 6;

/**
 * Cues a minute in a text subtitle file, over the stretch it covers (a "CD2" file covers half the
 * film, densely). Null when it can't be read.
 */
export function cuesPerMinute(text: string): number | null {
  const starts = [...text.matchAll(/(\d+):(\d\d):(\d\d)[,.](\d{3})\s*-->/g)].map((m) => +m[1]! * 3600 + +m[2]! * 60 + +m[3]! + +m[4]! / 1000);
  if (starts.length < 2) return starts.length ? 0 : null;
  const span = Math.max(...starts) - Math.min(...starts);
  return span > 0 ? starts.length / (span / 60) : null;
}

const cueStarts = (text: string) =>
  [...text.matchAll(/(\d+):(\d\d):(\d\d)[,.](\d{3})\s*-->/g)].map((m) => +m[1]! * 3600 + +m[2]! * 60 + +m[3]! + +m[4]! / 1000);

/** The stretch of the video a subtitle file covers: first and last cue start, in seconds. */
export function coverage(text: string): { firstS: number; lastS: number; cues: number } | null {
  const starts = cueStarts(text);
  if (!starts.length) return null;
  return { firstS: Math.min(...starts), lastS: Math.max(...starts), cues: starts.length };
}

/**
 * A file that covers only part of a film: one half of a "CD1/CD2" pair (Matchstick Men's stops
 * at 56 of 116 minutes; National Treasure's Spanish one is CD2, timed from zero) or a download
 * cut off mid-line (Treasure Planet). Short videos are left out: a wordless short with one song
 * (The Snowman) has lines in only a few minutes of it.
 */
export function isPartial(cov: { firstS: number; lastS: number; cues: number } | null, durationS: number): boolean {
  if (!cov || cov.cues < 20 || durationS < 40 * 60) return false;
  return cov.lastS - cov.firstS < 0.7 * durationS && (cov.lastS < 0.75 * durationS || cov.firstS > 0.25 * durationS);
}

export function coverageOf(file: string): { firstS: number; lastS: number; cues: number } | null {
  try {
    return coverage(fs.readFileSync(file, 'latin1'));
  } catch {
    return null;
  }
}

function cuesPerMinuteIn(file: string): number | null {
  try {
    return cuesPerMinute(fs.readFileSync(file, 'latin1'));
  } catch {
    return null;
  }
}

/** Subtitle files with neither timing set (by hand or auto sync) nor a check yet, oldest files first. */
export function uncheckedSubtitles(ctx: Ctx, limit: number): MediaStream[] {
  const done = new Set(
    (
      ctx.db.$client
        .prepare(`SELECT file_id AS fileId, sub_key AS k FROM subtitle_checks UNION SELECT file_id, sub_key FROM subtitle_timing WHERE source != 'download'`)
        .all() as { fileId: number; k: string }[]
    ).map((r) => `${r.fileId}:${r.k}`),
  );
  const rows = ctx.db.$client
    .prepare(
      `SELECT s.id FROM media_streams s JOIN media_files f ON f.id = s.file_id
        WHERE s.type = 'subtitle' AND s.external_path IS NOT NULL AND f.missing_since IS NULL AND f.probe_state = 'done' AND f.duration >= 600
        ORDER BY f.id, s.idx`,
    )
    .all() as { id: number }[];
  const out: MediaStream[] = [];
  for (const r of rows) {
    const st = ctx.db.select().from(mediaStreams).where(eq(mediaStreams.id, r.id)).get();
    if (!st || !isTextSubtitle(st.codec) || done.has(`${st.fileId}:${subKey(st)}`)) continue;
    out.push(st);
    if (out.length >= limit) break;
  }
  return out;
}

export function registerSubtitleCheck(ctx: Ctx): void {
  ctx.jobs.register(CHECK_JOB, (_p, jc) => runCheck(ctx, jc), { concurrency: 1, maxAttempts: 1 });
}

/** Queue a check run if the setting is on (it finds its own work). */
export function queueSubtitleCheck(ctx: Ctx, delayMs = 0): void {
  if (!ctx.settings.get().subtitleCheck) return;
  ctx.jobs.enqueue(CHECK_JOB, {}, { dedupeKey: CHECK_JOB, priority: -9, ...(delayMs ? { delayMs } : {}) });
}

function record(ctx: Ctx, st: MediaStream, o: CheckOutcome): void {
  const values = { state: o.state, offsetS: o.offsetS, speed: o.speed, checkedAt: new Date().toISOString() };
  ctx.db
    .insert(subtitleChecks)
    .values({ fileId: st.fileId, subKey: subKey(st), ...values })
    .onConflictDoUpdate({ target: [subtitleChecks.fileId, subtitleChecks.subKey], set: values })
    .run();
}

const PARTIAL_SWEEP_KEY = 'subtitle_partial_sweep';

/**
 * Files checked before opex looked for half-length subtitle files (CD1 of a CD1/CD2 pair, a cut-off
 * download) were never looked at again. Once, test what's already checked: it reads only the
 * subtitle text, no audio. Returns how many were found.
 */
export function sweepPartial(ctx: Ctx): number {
  if (ctx.settings.getValue<number>(PARTIAL_SWEEP_KEY) === 1) return 0;
  const rows = ctx.db.$client
    .prepare(
      `SELECT c.file_id AS fileId, c.sub_key AS subKey, s.external_path AS path, f.duration AS durationS
         FROM subtitle_checks c
         JOIN media_files f ON f.id = c.file_id AND f.missing_since IS NULL AND f.duration IS NOT NULL
         JOIN media_streams s ON s.file_id = c.file_id AND s.type = 'subtitle' AND s.external_path IS NOT NULL
        WHERE c.state IN ('ok', 'drift', 'unsure')`,
    )
    .all() as { fileId: number; subKey: string; path: string; durationS: number }[];
  let found = 0;
  const mark = ctx.db.$client.prepare(`UPDATE subtitle_checks SET state = 'partial', offset_s = 0, speed = 1 WHERE file_id = ? AND sub_key = ?`);
  for (const r of rows) {
    const st = ctx.db.select().from(mediaStreams).where(and(eq(mediaStreams.fileId, r.fileId), eq(mediaStreams.externalPath, r.path))).get();
    if (!st || subKey(st) !== r.subKey) continue;
    if (isPartial(coverageOf(r.path), r.durationS)) {
      mark.run(r.fileId, r.subKey);
      found++;
    }
  }
  ctx.settings.setValue(PARTIAL_SWEEP_KEY, 1);
  return found;
}

async function runCheck(ctx: Ctx, jc: JobContext): Promise<void> {
  if (!ctx.settings.get().subtitleCheck) return;
  const swept = sweepPartial(ctx);
  if (swept) jc.log.info({ partial: swept }, 'subtitle files that stop early, among those checked before');
  const todo = uncheckedSubtitles(ctx, BATCH);
  let drift = 0;
  for (let i = 0; i < todo.length; i++) {
    if (jc.signal.aborted) return;
    const st = todo[i]!;
    const file = ctx.db.select().from(mediaFiles).where(eq(mediaFiles.id, st.fileId)).get();
    const audio =
      ctx.db.select().from(mediaStreams).where(and(eq(mediaStreams.fileId, st.fileId), eq(mediaStreams.type, 'audio'), eq(mediaStreams.isDefault, true))).get() ??
      ctx.db.select().from(mediaStreams).where(and(eq(mediaStreams.fileId, st.fileId), eq(mediaStreams.type, 'audio'))).orderBy(mediaStreams.idx).get();
    if (!file?.duration || !audio) {
      record(ctx, st, { state: 'unsure', offsetS: 0, speed: 1 });
      continue;
    }
    // Half a film's lines can't be put right by timing: say so instead.
    if (isPartial(coverageOf(st.externalPath!), file.duration)) {
      record(ctx, st, { state: 'partial', offsetS: 0, speed: 1 });
      continue;
    }
    const input = ctx.downloads?.inputFor(file.path) ?? file.path;
    const at = (f: number) => syncSubtitle(ctx, { input, audioIndex: audio.idx, subtitle: st, positionS: file.duration! * f, durationS: file.duration! });
    try {
      // A third look, halfway, when the first two don't settle it (a quiet stretch, music).
      const a = await at(1 / 3);
      const b = await at(2 / 3);
      const first = classify(a, b);
      const timed = (s: SyncResult | null) => !!s && (s.matched || s.reason === 'unclear');
      let o = first.state === 'unsure' && timed(a) && timed(b) ? classify(a, b, await at(1 / 2)) : first;
      if (o.state === 'mismatch' && (cuesPerMinuteIn(st.externalPath!) ?? 0) < MISMATCH_MIN_CUES_PER_MIN) o = { state: 'unsure', offsetS: 0, speed: 1 };
      if (o.state === 'drift') drift++;
      record(ctx, st, o);
    } catch (err) {
      if (jc.signal.aborted) return;
      jc.log.debug({ fileId: st.fileId, sub: path.basename(st.externalPath ?? ''), err: (err as Error).message }, 'subtitle check failed');
      record(ctx, st, { state: 'unsure', offsetS: 0, speed: 1 });
    }
    jc.progress((i + 1) / todo.length);
  }
  if (drift) jc.log.info({ checked: todo.length, drift }, 'subtitles out of time');
  // More to do: this job goes back in the queue (a new one would be folded into this one).
  if (todo.length === BATCH) jc.deferUntil(new Date(Date.now() + 30_000), 'More subtitles to check');
}

/** Subtitle files that line up nowhere in their video (another episode or cut), for Needs attention. */
export function mismatchedSubtitles(ctx: Ctx): CheckedSubtitle[] {
  return checkedSubtitles(ctx, 'mismatch', true);
}

/** Subtitle files that cover only part of their video, for Needs attention. */
export function partialSubtitles(ctx: Ctx): CheckedSubtitle[] {
  return checkedSubtitles(ctx, 'partial', false);
}

type CheckedSubtitle = { fileId: number; itemId: number; subKey: string; path: string; durationS: number };

function checkedSubtitles(ctx: Ctx, state: CheckOutcome['state'], untimedOnly: boolean): CheckedSubtitle[] {
  return ctx.db.$client
    .prepare(
      `SELECT c.file_id AS fileId, f.item_id AS itemId, c.sub_key AS subKey, s.external_path AS path, f.duration AS durationS
         FROM subtitle_checks c
         JOIN media_files f ON f.id = c.file_id
         JOIN media_streams s ON s.file_id = c.file_id AND s.type = 'subtitle' AND s.external_path IS NOT NULL
        WHERE c.state = ? AND f.item_id IS NOT NULL AND f.missing_since IS NULL
          ${untimedOnly ? 'AND NOT EXISTS (SELECT 1 FROM subtitle_timing t WHERE t.file_id = c.file_id AND t.sub_key = c.sub_key)' : ''}
        LIMIT 1000`,
    )
    .all(state)
    .filter((r) => {
      const row = r as { subKey: string; path: string };
      return row.subKey === `file:${path.basename(row.path)}`;
    }) as CheckedSubtitle[];
}

/** Subtitles the check found out of time (and not fixed or timed since), for Needs attention. */
export function driftedSubtitles(ctx: Ctx): { fileId: number; itemId: number; subKey: string; path: string; offsetS: number; speed: number }[] {
  return ctx.db.$client
    .prepare(
      `SELECT c.file_id AS fileId, f.item_id AS itemId, c.sub_key AS subKey, c.offset_s AS offsetS, c.speed, s.external_path AS path
         FROM subtitle_checks c
         JOIN media_files f ON f.id = c.file_id
         JOIN media_streams s ON s.file_id = c.file_id AND s.type = 'subtitle' AND s.external_path IS NOT NULL
        WHERE c.state = 'drift' AND f.item_id IS NOT NULL AND f.missing_since IS NULL
          -- Timing set since (by hand, auto sync, or a download's frame rate that already covers it).
          AND NOT EXISTS (SELECT 1 FROM subtitle_timing t WHERE t.file_id = c.file_id AND t.sub_key = c.sub_key
                            AND (t.source != 'download' OR (abs(t.speed - c.speed) < 0.0001 AND abs(t.offset_s - c.offset_s) < ${DRIFT_MIN_S})))
        LIMIT 1000`,
    )
    .all()
    .filter((r) => {
      const row = r as { subKey: string; path: string };
      return row.subKey === `file:${path.basename(row.path)}`;
    }) as { fileId: number; itemId: number; subKey: string; path: string; offsetS: number; speed: number }[];
}

/** In words: "shows 2.4 s late", "drifts (timed for another frame rate)". */
export function describeDrift(offsetS: number, speed: number): string {
  const parts: string[] = [];
  if (speed !== 1) parts.push('drifts as it plays (timed for another frame rate)');
  if (Math.abs(offsetS) >= 0.1) parts.push(`shows ${Math.abs(offsetS).toFixed(1)} s ${offsetS > 0 ? 'early' : 'late'}`);
  return parts.join(' and ');
}

/** Apply a found fix: the subtitle's timing, for everyone. False if there's nothing to apply. */
export function applyDrift(ctx: Ctx, fileId: number, key: string): boolean {
  const c = ctx.db.select().from(subtitleChecks).where(and(eq(subtitleChecks.fileId, fileId), eq(subtitleChecks.subKey, key))).get();
  if (!c || c.state !== 'drift') return false;
  const st = ctx.db
    .select()
    .from(mediaStreams)
    .where(and(eq(mediaStreams.fileId, fileId), eq(mediaStreams.type, 'subtitle')))
    .all()
    .find((s) => subKey(s) === key);
  if (!st) return false;
  setTiming(ctx, fileId, st, { offsetS: c.offsetS, speed: c.speed, source: 'auto' });
  return true;
}
