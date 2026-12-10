/**
 * Subtitle auto-sync: lines a text subtitle track up with the speech in the audio.
 *
 * A few stretches of the chosen audio track (one around where the viewer is, two spread through
 * the rest of the file) are decoded to 16 kHz mono in the voice band. For 5.1/7.1 audio only the
 * centre channel is used: mixes put dialogue there, and leaving the other channels out keeps
 * most of the music and effects away. Each 10 ms is marked speech or not by its loudness against
 * the quiet and loud levels of the surrounding 30 seconds (so a loud action scene doesn't hide
 * the quiet conversation after it). The subtitle track gives a second on/off line: when a cue is
 * on screen. Every shift across ±60 s is scored by how well the two line up (whole lines, and
 * where speech starts against where cues start), summed over the stretches; the best one is the
 * delay to apply. It is searched at 100 ms steps, then refined at 10 ms.
 *
 * A subtitle file made for another release of the film can also run at the wrong speed: timed
 * against 25 fps when this copy is 23.976 fps, so it slides further out the longer it plays. For
 * a text track each of the common frame-rate ratios is tried as well, and the one whose best
 * shift stands out most wins: with stretches spread through the file, only the right speed lines
 * them all up at once. Players apply it as `shown at = cue time × speed + offset` (mpv's
 * sub-speed and sub-delay).
 *
 * `apps/server/bench/subsync.ts` measures this on real files (see its header).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { isTextSubtitle, type SubtitleSyncResult } from '@opex/shared';
import { and, eq } from 'drizzle-orm';
import type { Ctx } from '../context';
import { mediaStreams, type MediaStream } from '../db/schema';
import { ensureVtt, hasFullVtt } from './subtitles';
import { guardedInput } from './inputGuard';

export const RATE = 16_000;
export const FRAME_S = 0.01;
const FRAME = Math.round(RATE * FRAME_S);
/** Frames per step of the coarse search (100 ms). */
const COARSE = 10;
/** Audio looked at per sync, in all, and how far before the viewer's position it starts. */
export const WINDOW_S = 600;
const LEAD_S = 120;
/** Largest shift searched, either way. */
export const MAX_SHIFT_S = 60;
/**
 * Below this the best shift doesn't stand out from the others: don't apply it. Confidence maps
 * how far the best shift's score stands above all the others (in standard deviations) from
 * 3 (0, what unrelated subtitles reach) to 9 (1); 0.25 is 4.5 deviations.
 */
export const MIN_CONFIDENCE = 0.25;

export type SyncResult = SubtitleSyncResult;

/** The parts of the method that can be switched (for the benchmark); the defaults are what ships. */
export interface SyncMethod {
  /** Decode only the centre channel when the audio has one (5.1, 7.1…). */
  centre: boolean;
  /** Speech levels from the surrounding 30 s rather than the whole stretch. */
  localLevels: boolean;
  /** How many stretches to split WINDOW_S into (1: one around the viewer). */
  windows: number;
  /** Also score where speech starts against where cues start. */
  onsets: boolean;
  /** With onsets: settle the exact shift on the speech boxes alone, within a second of the combined pick. */
  refine?: boolean;
  /** Another speech detector to use instead of loudness (the benchmark tries some). */
  detect?: (pcm: Int16Array) => Uint8Array;
}
export const DEFAULT_METHOD: SyncMethod = { centre: true, localLevels: true, windows: 3, onsets: true, refine: true };

/**
 * Speeds tried for separate subtitle files: 1, and the frame-rate mix-ups that make a file
 * drift (25 ↔ 23.976, 24 ↔ 23.976, 25 ↔ 24), each way.
 */
export const DRIFT_SPEEDS = [1, 25 / (24000 / 1001), (24000 / 1001) / 25, 24 / (24000 / 1001), (24000 / 1001) / 24, 25 / 24, 24 / 25];
/** Another speed has to beat 1 by this many standard deviations: no speed change on a near-tie. */
const SPEED_MARGIN = 1;

/** Speech levels are measured over this many frames around each point (30 s)… */
const LEVEL_SPAN = 3000;
/** …and re-measured every this many frames (5 s). */
const LEVEL_STEP = 500;

/** Speech (1) or not (0) for each 10 ms frame of 16 kHz mono PCM. */
export function voicedFrames(pcm: Int16Array, localLevels = DEFAULT_METHOD.localLevels): Uint8Array {
  const n = Math.floor(pcm.length / FRAME);
  const out = new Uint8Array(n);
  if (n === 0) return out;
  const energy = new Float64Array(n);
  for (let f = 0; f < n; f++) {
    let sum = 0;
    for (let i = f * FRAME, end = i + FRAME; i < end; i++) sum += pcm[i]! * pcm[i]!;
    energy[f] = Math.log10(sum / FRAME + 1);
  }
  const mark = (from: number, to: number, levelsFrom: number, levelsTo: number, loudP: number) => {
    const sorted = Float64Array.from(energy.subarray(levelsFrom, levelsTo)).sort();
    const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
    const quiet = at(0.2);
    const loud = at(loudP);
    // Barely any difference between quiet and loud: silence, or steady noise.
    if (loud - quiet < 0.5) return;
    const threshold = quiet + 0.4 * (loud - quiet);
    for (let f = from; f < to; f++) out[f] = energy[f]! > threshold ? 1 : 0;
  };
  if (!localLevels || n <= LEVEL_SPAN) mark(0, n, 0, n, 0.97);
  else {
    for (let c = 0; c < n; c += LEVEL_STEP) {
      const lo = Math.max(0, Math.min(c + LEVEL_STEP / 2 - LEVEL_SPAN / 2, n - LEVEL_SPAN));
      mark(c, Math.min(n, c + LEVEL_STEP), lo, lo + LEVEL_SPAN, 0.95);
    }
  }
  // Words have short gaps; a line of dialogue doesn't. Close gaps under 0.3 s, drop blips under 0.1 s.
  setShortRuns(out, 0, 30, 1);
  setShortRuns(out, 1, 10, 0);
  return out;
}

/** Runs of `value` no longer than `max` frames (between other frames) become `to`. */
export function setShortRuns(a: Uint8Array, value: 0 | 1, max: number, to: 0 | 1): void {
  let i = 0;
  while (i < a.length) {
    if (a[i] !== value) {
      i++;
      continue;
    }
    let j = i;
    while (j < a.length && a[j] === value) j++;
    // Gaps are only closed between speech, not at the stretch's ends.
    const inner = value === 1 || (i > 0 && j < a.length);
    if (inner && j - i <= max) a.fill(to, i, j);
    i = j;
  }
}

/** On (1) while any cue is on screen, for `n` 10 ms frames from `fromS`. */
export function cueFrames(cues: [number, number][], fromS: number, n: number): Uint8Array {
  const out = new Uint8Array(n);
  for (const [a, b] of cues) {
    const i0 = Math.max(0, Math.round((a - fromS) / FRAME_S));
    const i1 = Math.min(n, Math.round((b - fromS) / FRAME_S));
    if (i1 > i0) out.fill(1, i0, i1);
  }
  return out;
}

/** Half-width (frames) of the soft peak put on each speech start and cue start. */
const ONSET_SPREAD = 15;

/** A soft peak at each 0 → 1 step of `a`. */
function onsetLine(a: Uint8Array): Float64Array {
  const out = new Float64Array(a.length);
  for (let i = 1; i < a.length; i++) if (a[i] && !a[i - 1]) spread(out, i);
  return out;
}

/** A soft peak at the start of every cue, for `n` frames from `fromS`. */
function cueStartLine(cues: [number, number][], fromS: number, n: number): Float64Array {
  const out = new Float64Array(n);
  for (const [a] of cues) {
    const i = Math.round((a - fromS) / FRAME_S);
    if (i >= -ONSET_SPREAD && i < n + ONSET_SPREAD) spread(out, i);
  }
  return out;
}

function spread(out: Float64Array, i: number): void {
  for (let d = -ONSET_SPREAD; d <= ONSET_SPREAD; d++) {
    const j = i + d;
    if (j >= 0 && j < out.length) out[j]! += 1 - Math.abs(d) / (ONSET_SPREAD + 1);
  }
}

/** Means of `size`-frame blocks, centred on the whole line's mean. */
function blocks(a: ArrayLike<number>, size: number): Float64Array {
  const n = Math.floor(a.length / size);
  const out = new Float64Array(n);
  let total = 0;
  for (let j = 0; j < n; j++) {
    let s = 0;
    for (let i = j * size, end = i + size; i < end; i++) s += a[i]!;
    out[j] = s / size;
    total += out[j]!;
  }
  const mean = n ? total / n : 0;
  for (let j = 0; j < n; j++) out[j]! -= mean;
  return out;
}

/** Σ speech[j] · cues[j − k + m]: how well the cues line up with speech shifted later by k. */
function score(speech: Float64Array, cues: Float64Array, k: number, m: number): number {
  let s = 0;
  const base = m - k;
  for (let j = 0; j < speech.length; j++) s += speech[j]! * (cues[j + base] ?? 0);
  return s;
}

/** How far the best point of a score curve stands above the rest (leaving out its own 1.5 s shoulders). */
function peak(curve: Float64Array): { best: number; z: number } {
  let best = 0;
  for (let i = 0; i < curve.length; i++) if (curve[i]! > curve[best]!) best = i;
  let sum = 0;
  let sumSq = 0;
  let count = 0;
  for (let i = 0; i < curve.length; i++) {
    if (Math.abs(i - best) <= 15) continue;
    sum += curve[i]!;
    sumSq += curve[i]! * curve[i]!;
    count++;
  }
  const mean = count ? sum / count : 0;
  const sd = count ? Math.sqrt(Math.max(0, sumSq / count - mean * mean)) : 0;
  return { best, z: sd > 0 ? (curve[best]! - mean) / sd : 0 };
}

const confidenceOf = (z: number) => Math.round(Math.max(0, Math.min(1, (z - 3) / 6)) * 100) / 100;

/** Each curve scaled to mean 0 and standard deviation 1, then added (so neither dominates). */
function addNormalised(into: Float64Array, curve: Float64Array): number {
  let sum = 0;
  let sumSq = 0;
  for (const v of curve) {
    sum += v;
    sumSq += v * v;
  }
  const mean = sum / curve.length;
  const sd = Math.sqrt(Math.max(0, sumSq / curve.length - mean * mean)) || 1;
  for (let i = 0; i < curve.length; i++) into[i]! += (curve[i]! - mean) / sd;
  return sd;
}

/** A stretch of speech frames and where it starts in the file. */
export interface SpeechWindow {
  fromS: number;
  speech: Uint8Array;
}

function searchWindows(wins: SpeechWindow[], cues: [number, number][], maxShift: number, onsets: boolean, refine = false): { offsetS: number; confidence: number; z: number } {
  const mc = Math.floor(maxShift / COARSE);
  const prepared = wins.map((w) => {
    const n = w.speech.length;
    const lineFrom = w.fromS - maxShift * FRAME_S;
    return {
      speech: w.speech,
      line: cueFrames(cues, lineFrom, n + 2 * maxShift),
      starts: onsets ? cueStartLine(cues, lineFrom, n + 2 * maxShift) : null,
      speechOn: onsets ? onsetLine(w.speech) : null,
    };
  });
  // Coarse: 100 ms blocks across the whole range, summed over the stretches.
  const box = new Float64Array(2 * mc + 1);
  const edge = new Float64Array(2 * mc + 1);
  for (const p of prepared) {
    const sc = blocks(p.speech, COARSE);
    const cc = blocks(p.line, COARSE);
    for (let k = -mc; k <= mc; k++) box[k + mc]! += score(sc, cc, k, mc);
    if (p.starts && p.speechOn) {
      const so = blocks(p.speechOn, COARSE);
      const co = blocks(p.starts, COARSE);
      for (let k = -mc; k <= mc; k++) edge[k + mc]! += score(so, co, k, mc);
    }
  }
  let curve = box;
  let boxSd = 1;
  let edgeSd = 1;
  if (onsets) {
    curve = new Float64Array(2 * mc + 1);
    boxSd = addNormalised(curve, box);
    edgeSd = addNormalised(curve, edge);
  }
  const { best: picked, z } = peak(curve);
  // Onsets find the right neighbourhood; the boxes say where in it the speech really lines up.
  const boxOnly = onsets && refine;
  let best = picked;
  if (boxOnly) {
    for (let i = Math.max(0, picked - 10); i <= Math.min(box.length - 1, picked + 10); i++) if (box[i]! > box[best]!) best = i;
  }

  // Fine: 10 ms frames around the coarse winner, both scores weighted as in the coarse search.
  const centre = (best - mc) * COARSE;
  const fine = prepared.map((p) => ({
    sf: blocks(p.speech, 1),
    cf: blocks(p.line, 1),
    so: p.speechOn ? blocks(p.speechOn, 1) : null,
    co: p.starts ? blocks(p.starts, 1) : null,
  }));
  let fineK = centre;
  let fineTop = Number.NEGATIVE_INFINITY;
  for (let k = Math.max(-maxShift, centre - COARSE * 1.5); k <= Math.min(maxShift, centre + COARSE * 1.5); k++) {
    let s = 0;
    for (const f of fine) {
      s += score(f.sf, f.cf, k, maxShift) / boxSd;
      if (f.so && f.co && !boxOnly) s += score(f.so, f.co, k, maxShift) / edgeSd;
    }
    if (s > fineTop) {
      fineTop = s;
      fineK = k;
    }
  }
  return { offsetS: Math.round(fineK * FRAME_S * 100) / 100, confidence: confidenceOf(z), z };
}

/**
 * The shift that best lines up a cue line with speech. `speech` has n frames; `cueLine` has
 * n + 2·maxShift frames and starts maxShift frames earlier, so every shift has cues to compare.
 */
export function bestOffset(speech: Uint8Array, cueLine: Uint8Array, maxShift: number): { offsetS: number; confidence: number } {
  const mc = Math.floor(maxShift / COARSE);
  const sc = blocks(speech, COARSE);
  const cc = blocks(cueLine, COARSE);
  const curve = new Float64Array(2 * mc + 1);
  for (let k = -mc; k <= mc; k++) curve[k + mc] = score(sc, cc, k, mc);
  const { best, z } = peak(curve);
  const sf = blocks(speech, 1);
  const cf = blocks(cueLine, 1);
  const centre = (best - mc) * COARSE;
  let fineK = centre;
  let fineTop = Number.NEGATIVE_INFINITY;
  for (let k = Math.max(-maxShift, centre - COARSE * 1.5); k <= Math.min(maxShift, centre + COARSE * 1.5); k++) {
    const s = score(sf, cf, k, maxShift);
    if (s > fineTop) {
      fineTop = s;
      fineK = k;
    }
  }
  return { offsetS: Math.round(fineK * FRAME_S * 100) / 100, confidence: confidenceOf(z) };
}

/**
 * The speed and shift that best line cues up with the speech in one or more stretches. Cue
 * times are scaled by each speed (about the start of the file, where frame-based timings begin)
 * before the shift is searched.
 */
export function timingFromWindows(
  wins: SpeechWindow[],
  cues: [number, number][],
  maxShift: number,
  speeds: number[] = [1],
  onsets = DEFAULT_METHOD.onsets,
  refine = DEFAULT_METHOD.refine ?? false,
): { offsetS: number; confidence: number; speed: number } {
  let best: { offsetS: number; confidence: number; z: number; speed: number } | null = null;
  for (const speed of speeds) {
    const scaled = speed === 1 ? cues : cues.map(([a, b]): [number, number] => [a * speed, b * speed]);
    const r = { ...searchWindows(wins, scaled, maxShift, onsets, refine), speed };
    const margin = best && best.speed === 1 ? SPEED_MARGIN : 0;
    if (!best || r.z > best.z + margin) best = r;
  }
  const { offsetS, confidence, speed } = best!;
  return { offsetS, confidence, speed };
}

/** timingFromWindows for a single stretch of speech starting at `fromS`. */
export function bestTiming(
  speech: Uint8Array,
  cues: [number, number][],
  fromS: number,
  maxShift: number,
  speeds: number[] = [1],
  onsets = DEFAULT_METHOD.onsets,
): { offsetS: number; confidence: number; speed: number } {
  return timingFromWindows([{ fromS, speech }], cues, maxShift, speeds, onsets);
}

/**
 * Where to listen: `count` stretches adding up to WINDOW_S (or one stretch of the whole file, if
 * it's short). The first sits around the viewer's position; the others are spread through the
 * rest of the file, as far from it and from each other as they fit.
 */
export function planWindows(positionS: number, durationS: number, count: number): { fromS: number; durS: number }[] {
  const total = durationS > 0 ? Math.min(WINDOW_S, durationS) : WINDOW_S;
  const clamp = (from: number, len: number) => Math.max(0, durationS > 0 ? Math.min(from, durationS - len) : from);
  if (count <= 1 || !(durationS > WINDOW_S * 1.5)) return [{ fromS: clamp(positionS - LEAD_S, total), durS: total }];
  const len = total / count;
  const out = [{ fromS: clamp(positionS - len / 3, len), durS: len }];
  // Evenly spaced candidate starts; take the ones furthest from those already chosen.
  const slots = Array.from({ length: 12 }, (_, i) => clamp(((i + 0.5) / 12) * durationS - len / 2, len));
  while (out.length < count) {
    let pick = slots[0]!;
    let far = -1;
    for (const s of slots) {
      const d = Math.min(...out.map((o) => Math.abs(o.fromS - s)));
      if (d > far) {
        far = d;
        pick = s;
      }
    }
    if (far < len) break;
    out.push({ fromS: pick, durS: len });
  }
  return out.sort((a, b) => a.fromS - b.fromS);
}

/** Does this audio layout have a centre channel (where dialogue is mixed)? */
export function hasCentre(layout: string | null | undefined, channels: number | null | undefined): boolean {
  if (layout) return /^(3\.[01]|4\.[01]|5\.[01]|6\.[01]|7\.[01])(\(|$)/.test(layout) || /\bFC\b/.test(layout);
  return channels === 6 || channels === 8;
}

const TIMING = /^((?:\d+:)?\d{1,2}:\d{2}[.,]\d{3})\s+-->\s+((?:\d+:)?\d{1,2}:\d{2}[.,]\d{3})/;

function seconds(t: string): number {
  const parts = t.replace(',', '.').split(':').map(Number);
  return parts.reduce((acc, p) => acc * 60 + p, 0);
}

/** [start, end] of every cue in a WebVTT document. */
export function parseCueTimes(vtt: string): [number, number][] {
  const out: [number, number][] = [];
  for (const line of vtt.split(/\r?\n/)) {
    const m = TIMING.exec(line.trim());
    if (m) out.push([seconds(m[1]!), seconds(m[2]!)]);
  }
  return out;
}

/** Run ffmpeg and collect its output. */
function capture(ffmpegPath: string, argv: string[], timeoutMs: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath, argv, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const chunks: Buffer[] = [];
    let err = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.stdout.on('data', (d: Buffer) => chunks.push(d));
    p.stderr.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-2000)));
    p.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(chunks));
      else reject(new Error(`ffmpeg exited ${code}: ${err.slice(-300)}`));
    });
  });
}

/**
 * The audio track from `fromS` for `durS` seconds as 16 kHz mono samples in the voice band: the
 * centre channel alone when `centre` is set (falling back to the full downmix if the track
 * turns out not to have one), else every channel mixed down.
 */
export async function decodeSpeechBand(
  ffmpegPath: string,
  input: string,
  streamIndex: number,
  fromS: number,
  durS: number,
  centre = false,
): Promise<Int16Array> {
  const band = 'highpass=f=300,lowpass=f=3400';
  const run = (useCentre: boolean) =>
    capture(
      ffmpegPath,
      [
        '-hide_banner', '-loglevel', 'error', '-nostdin',
        '-ss', fromS.toFixed(3), ...guardedInput(input),
        '-map', `0:${streamIndex}`, '-t', durS.toFixed(3), '-vn', '-sn', '-dn',
        ...(useCentre ? ['-af', `pan=mono|c0=FC,${band}`] : ['-ac', '1', '-af', band]),
        '-ar', String(RATE), '-c:a', 'pcm_s16le', '-f', 's16le', 'pipe:1',
      ],
      180_000,
    );
  let buf: Buffer;
  if (centre) {
    try {
      buf = await run(true);
    } catch {
      buf = await run(false);
    }
  } else buf = await run(false);
  const samples = new Int16Array(Math.floor(buf.length / 2));
  for (let i = 0; i < samples.length; i++) samples[i] = buf.readInt16LE(i * 2);
  return samples;
}

/** Cue times of an embedded text subtitle stream between `fromS` and `toS`, read from the file. */
export async function embeddedCues(ffmpegPath: string, input: string, idx: number, fromS: number, toS: number): Promise<[number, number][]> {
  // Input seek with copyts keeps the cue times absolute.
  const from = Math.max(0, fromS);
  const argv = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-ss', from.toFixed(3), '-copyts', ...guardedInput(input), '-map', `0:${idx}`, '-c:s', 'webvtt', '-f', 'webvtt', '-to', (toS + 1).toFixed(3), 'pipe:1'];
  return parseCueTimes((await capture(ffmpegPath, argv, 180_000)).toString('utf8'));
}

/** Cue times of a text subtitle stream inside any of `ranges` ([from, to] seconds). */
async function cueTimes(ctx: Ctx, stream: MediaStream, input: string, ranges: [number, number][]): Promise<[number, number][]> {
  let all: [number, number][];
  if (stream.externalPath || hasFullVtt(ctx, stream)) {
    all = parseCueTimes(fs.readFileSync(await ensureVtt(ctx, stream), 'utf8'));
  } else {
    // Only the stretches needed: reading a whole embedded track means reading the whole file.
    const parts = await Promise.all(ranges.map(([a, b]) => embeddedCues(ctx.config.ffmpegPath, input, stream.idx, a, b)));
    const seen = new Set<string>();
    all = parts.flat().filter(([a, b]) => {
      const k = `${a}:${b}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    all.sort((x, y) => x[0] - y[0]);
  }
  return all.filter(([a, b]) => ranges.some(([from, to]) => b > from && a < to));
}

/** Does this file's audio stream `idx` have a centre channel? */
function audioHasCentre(ctx: Ctx, fileId: number, idx: number): boolean {
  const row = ctx.db
    .select({ channels: mediaStreams.channels, layout: mediaStreams.channelLayout })
    .from(mediaStreams)
    .where(and(eq(mediaStreams.fileId, fileId), eq(mediaStreams.idx, idx), eq(mediaStreams.type, 'audio')))
    .get();
  return row ? hasCentre(row.layout, row.channels) : false;
}

const share = (a: Uint8Array, i0 = 0, i1 = a.length) => {
  let s = 0;
  for (let i = i0; i < i1; i++) s += a[i]!;
  return i1 > i0 ? s / (i1 - i0) : 0;
};

/** Where sync gets its audio and cues from (the benchmark swaps in cached or shifted ones). */
export interface SyncSource {
  /** Speech-band samples of the audio from `fromS` for `durS` seconds. */
  decode(fromS: number, durS: number, centre: boolean): Promise<Int16Array>;
  /** Cue times that fall inside any of `ranges` ([from, to] seconds). */
  cues(ranges: [number, number][]): Promise<[number, number][]>;
  /** Whether the audio has a centre channel. */
  centre: boolean;
  /** The subtitle codec (styled ASS/SSA is never sped up). */
  codec: string | null;
}

/** The sync itself, from any source of audio and cues. */
export async function runSync(src: SyncSource, positionS: number, durationS: number, method: SyncMethod = DEFAULT_METHOD): Promise<SyncResult> {
  const plan = planWindows(positionS, durationS, method.windows);
  // Any text track can drift (a separate file, or one remuxed in from another release); the
  // right speed wins clearly when it's 1. Styled ASS stays offset-only: its renderer can't speed up.
  const codec = (src.codec ?? '').toLowerCase();
  const speeds = codec !== 'ass' && codec !== 'ssa' ? DRIFT_SPEEDS : [1];
  const slowest = Math.min(...speeds);
  const fastest = Math.max(...speeds);
  const centre = method.centre && src.centre;
  // Cues that could land in each stretch at any speed and shift tried.
  const ranges = plan.map((w): [number, number] => [(w.fromS - MAX_SHIFT_S) / fastest, (w.fromS + w.durS + MAX_SHIFT_S) / slowest]);
  const [pcms, cues] = await Promise.all([Promise.all(plan.map((w) => src.decode(w.fromS, w.durS, centre))), src.cues(ranges)]);
  const maxShift = Math.round(MAX_SHIFT_S / FRAME_S);
  const wins: SpeechWindow[] = [];
  let cuesSeen = false;
  plan.forEach((w, i) => {
    const speech = method.detect ? method.detect(pcms[i]!) : voicedFrames(pcms[i]!, method.localLevels);
    const n = speech.length;
    if (n === 0 || share(speech) < 0.03) return;
    if (share(cueFrames(cues, w.fromS - MAX_SHIFT_S, n + 2 * maxShift)) >= 0.03) cuesSeen = true;
    wins.push({ fromS: w.fromS, speech });
  });
  if (!wins.length) return { matched: false, offsetS: 0, confidence: 0, speed: 1, reason: 'no_speech' };
  if (!cuesSeen) return { matched: false, offsetS: 0, confidence: 0, speed: 1, reason: 'no_cues' };
  const { offsetS, confidence, speed } = timingFromWindows(wins, cues, maxShift, speeds, method.onsets, method.refine);
  const matched = confidence >= MIN_CONFIDENCE;
  return matched ? { matched, offsetS, confidence, speed } : { matched, offsetS, confidence, speed: 1, reason: 'unclear' };
}

const running = new Map<string, Promise<SyncResult>>();

/** Find the subtitle timing that matches the speech around `positionS` (and elsewhere in the file). */
export function syncSubtitle(
  ctx: Ctx,
  opts: { input: string; audioIndex: number; subtitle: MediaStream; positionS: number; durationS: number },
): Promise<SyncResult> {
  if (!isTextSubtitle(opts.subtitle.codec)) return Promise.reject(new Error('not a text subtitle'));
  const key = `${opts.input}:${opts.audioIndex}:${opts.subtitle.id}:${Math.round(opts.positionS / 30)}`;
  const existing = running.get(key);
  if (existing) return existing;
  const src: SyncSource = {
    decode: (fromS, durS, centre) => decodeSpeechBand(ctx.config.ffmpegPath, opts.input, opts.audioIndex, fromS, durS, centre),
    cues: (ranges) => cueTimes(ctx, opts.subtitle, opts.input, ranges),
    centre: audioHasCentre(ctx, opts.subtitle.fileId, opts.audioIndex),
    codec: opts.subtitle.codec,
  };
  const job = runSync(src, opts.positionS, opts.durationS).finally(() => running.delete(key));
  running.set(key, job);
  return job;
}
