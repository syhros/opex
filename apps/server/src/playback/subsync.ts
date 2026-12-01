/**
 * Subtitle auto-sync: lines a text subtitle track up with the speech in the audio.
 *
 * About ten minutes of the chosen audio track around where the viewer is gets decoded to 16 kHz
 * mono and band-passed to the voice range. It is cut into 10 ms frames, each marked speech or
 * not by its loudness against that stretch's own quiet and loud levels. The subtitle track gives
 * a second on/off line: when a cue is on screen. The shift that best lines the two up is the
 * delay to apply. It is searched at 100 ms steps across ±60 s, then refined at 10 ms.
 *
 * A subtitle file made for another release of the film can also run at the wrong speed: timed
 * against 25 fps when this copy is 23.976 fps, so it slides further out the longer it plays. For
 * a text track (usually a separate file, sometimes one remuxed in) each of the common frame-rate
 * ratios is tried as well, and the one whose best shift stands out most wins. Players apply it as
 * `shown at = cue time × speed + offset` (mpv's sub-speed and sub-delay).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { isTextSubtitle, type SubtitleSyncResult } from '@opex/shared';
import type { Ctx } from '../context';
import type { MediaStream } from '../db/schema';
import { ensureVtt, hasFullVtt } from './subtitles';

export const RATE = 16_000;
export const FRAME_S = 0.01;
const FRAME = Math.round(RATE * FRAME_S);
/** Frames per step of the coarse search (100 ms). */
const COARSE = 10;
/** Audio looked at per sync, and how far before the viewer's position it starts. */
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

/**
 * Speeds tried for separate subtitle files: 1, and the frame-rate mix-ups that make a file
 * drift (25 ↔ 23.976, 24 ↔ 23.976, 25 ↔ 24), each way.
 */
export const DRIFT_SPEEDS = [1, 25 / (24000 / 1001), (24000 / 1001) / 25, 24 / (24000 / 1001), (24000 / 1001) / 24, 25 / 24, 24 / 25];
/** Another speed has to beat 1 by this many standard deviations: no speed change on a near-tie. */
const SPEED_MARGIN = 1;

/** Speech (1) or not (0) for each 10 ms frame of 16 kHz mono PCM. */
export function voicedFrames(pcm: Int16Array): Uint8Array {
  const n = Math.floor(pcm.length / FRAME);
  const out = new Uint8Array(n);
  if (n === 0) return out;
  const energy = new Float64Array(n);
  for (let f = 0; f < n; f++) {
    let sum = 0;
    for (let i = f * FRAME, end = i + FRAME; i < end; i++) sum += pcm[i]! * pcm[i]!;
    energy[f] = Math.log10(sum / FRAME + 1);
  }
  const sorted = Float64Array.from(energy).sort();
  const at = (p: number) => sorted[Math.min(n - 1, Math.floor(p * n))]!;
  const quiet = at(0.2);
  const loud = at(0.97);
  // Barely any difference between quiet and loud: silence, or steady noise.
  if (loud - quiet < 0.5) return out;
  const threshold = quiet + 0.4 * (loud - quiet);
  for (let f = 0; f < n; f++) out[f] = energy[f]! > threshold ? 1 : 0;
  // Words have short gaps; a line of dialogue doesn't. Close gaps under 0.3 s, drop blips under 0.1 s.
  setShortRuns(out, 0, 30, 1);
  setShortRuns(out, 1, 10, 0);
  return out;
}

/** Runs of `value` no longer than `max` frames (between other frames) become `to`. */
function setShortRuns(a: Uint8Array, value: 0 | 1, max: number, to: 0 | 1): void {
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

/** Means of `size`-frame blocks, centred on the whole line's mean. */
function blocks(a: Uint8Array, size: number): Float64Array {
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

/**
 * The shift that best lines up a cue line with speech. `speech` has n frames; `cueLine` has
 * n + 2·maxShift frames and starts maxShift frames earlier, so every shift has cues to compare.
 */
export function bestOffset(speech: Uint8Array, cueLine: Uint8Array, maxShift: number): { offsetS: number; confidence: number } {
  const { offsetS, confidence } = searchOffset(speech, cueLine, maxShift);
  return { offsetS, confidence };
}

function searchOffset(speech: Uint8Array, cueLine: Uint8Array, maxShift: number): { offsetS: number; confidence: number; z: number } {
  // Coarse: 100 ms blocks across the whole range.
  const sc = blocks(speech, COARSE);
  const cc = blocks(cueLine, COARSE);
  const mc = Math.floor(maxShift / COARSE);
  const curve = new Float64Array(2 * mc + 1);
  let best = 0;
  for (let k = -mc; k <= mc; k++) {
    curve[k + mc] = score(sc, cc, k, mc);
    if (curve[k + mc]! > curve[best]!) best = k + mc;
  }
  // How far the best score stands above the rest of the range (leaving out its own shoulders,
  // 1.5 s either side), in standard deviations.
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
  const z = sd > 0 ? (curve[best]! - mean) / sd : 0;
  const confidence = Math.max(0, Math.min(1, (z - 3) / 6));

  // Fine: 10 ms frames around the coarse winner.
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
  return { offsetS: Math.round(fineK * FRAME_S * 100) / 100, confidence: Math.round(confidence * 100) / 100, z };
}

/**
 * The speed and shift that best line cues up with speech. `speech` starts at `fromS`; cue times
 * are scaled by each speed (about the start of the file, where frame-based timings begin)
 * before the shift is searched.
 */
export function bestTiming(
  speech: Uint8Array,
  cues: [number, number][],
  fromS: number,
  maxShift: number,
  speeds: number[] = [1],
): { offsetS: number; confidence: number; speed: number } {
  let best: { offsetS: number; confidence: number; z: number; speed: number } | null = null;
  for (const speed of speeds) {
    const scaled = speed === 1 ? cues : cues.map(([a, b]): [number, number] => [a * speed, b * speed]);
    const r = { ...searchOffset(speech, cueFrames(scaled, fromS - maxShift * FRAME_S, speech.length + 2 * maxShift), maxShift), speed };
    const margin = best && best.speed === 1 ? SPEED_MARGIN : 0;
    if (!best || r.z > best.z + margin) best = r;
  }
  const { offsetS, confidence, speed } = best!;
  return { offsetS, confidence, speed };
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
function capture(ctx: Ctx, argv: string[], timeoutMs: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const p = spawn(ctx.config.ffmpegPath, argv, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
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

/** The audio track from `fromS` for `durS` seconds as 16 kHz mono samples in the voice band. */
async function decodeSpeechBand(ctx: Ctx, input: string, streamIndex: number, fromS: number, durS: number): Promise<Int16Array> {
  const argv = [
    '-hide_banner', '-loglevel', 'error', '-nostdin',
    '-ss', fromS.toFixed(3), '-i', input,
    '-map', `0:${streamIndex}`, '-t', durS.toFixed(3), '-vn', '-sn', '-dn',
    '-ac', '1', '-ar', String(RATE), '-af', 'highpass=f=300,lowpass=f=3400',
    '-c:a', 'pcm_s16le', '-f', 's16le', 'pipe:1',
  ];
  const buf = await capture(ctx, argv, 180_000);
  const samples = new Int16Array(Math.floor(buf.length / 2));
  for (let i = 0; i < samples.length; i++) samples[i] = buf.readInt16LE(i * 2);
  return samples;
}

/** Cue times of a text subtitle stream between `fromS` and `toS`. */
async function cueTimes(ctx: Ctx, stream: MediaStream, input: string, fromS: number, toS: number): Promise<[number, number][]> {
  let vtt: string;
  if (stream.externalPath || hasFullVtt(ctx, stream)) {
    vtt = fs.readFileSync(await ensureVtt(ctx, stream), 'utf8');
  } else {
    // Just this stretch of an embedded track. Input seek with copyts keeps the cue times absolute.
    const from = Math.max(0, fromS);
    const argv = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-ss', from.toFixed(3), '-copyts', '-i', input, '-map', `0:${stream.idx}`, '-c:s', 'webvtt', '-f', 'webvtt', '-to', (toS + 1).toFixed(3), 'pipe:1'];
    vtt = (await capture(ctx, argv, 180_000)).toString('utf8');
  }
  return parseCueTimes(vtt).filter(([a, b]) => b > fromS && a < toS);
}

const running = new Map<string, Promise<SyncResult>>();

/** Find the subtitle delay that matches the speech around `positionS`. */
export function syncSubtitle(
  ctx: Ctx,
  opts: { input: string; audioIndex: number; subtitle: MediaStream; positionS: number; durationS: number },
): Promise<SyncResult> {
  if (!isTextSubtitle(opts.subtitle.codec)) return Promise.reject(new Error('not a text subtitle'));
  const span = opts.durationS > 0 ? Math.min(WINDOW_S, opts.durationS) : WINDOW_S;
  const from = Math.max(0, Math.min(opts.positionS - LEAD_S, (opts.durationS || span) - span));
  const key = `${opts.input}:${opts.audioIndex}:${opts.subtitle.id}:${Math.round(from / 30)}`;
  const existing = running.get(key);
  if (existing) return existing;
  const job = (async (): Promise<SyncResult> => {
    // Any text track can drift (a separate file, or one remuxed in from another release); the
    // right speed wins clearly when it's 1. Styled ASS stays offset-only: its renderer can't speed up.
    const codec = (opts.subtitle.codec ?? '').toLowerCase();
    const speeds = codec !== 'ass' && codec !== 'ssa' ? DRIFT_SPEEDS : [1];
    const slowest = Math.min(...speeds);
    const fastest = Math.max(...speeds);
    const [pcm, cues] = await Promise.all([
      decodeSpeechBand(ctx, opts.input, opts.audioIndex, from, span),
      cueTimes(ctx, opts.subtitle, opts.input, (from - MAX_SHIFT_S) / fastest, (from + span + MAX_SHIFT_S) / slowest),
    ]);
    const speech = voicedFrames(pcm);
    const n = speech.length;
    const maxShift = Math.round(MAX_SHIFT_S / FRAME_S);
    const line = cueFrames(cues, from - MAX_SHIFT_S, n + 2 * maxShift);
    const share = (a: Uint8Array, i0 = 0, i1 = a.length) => {
      let s = 0;
      for (let i = i0; i < i1; i++) s += a[i]!;
      return i1 > i0 ? s / (i1 - i0) : 0;
    };
    if (n === 0 || share(speech) < 0.03) return { matched: false, offsetS: 0, confidence: 0, speed: 1, reason: 'no_speech' };
    if (share(line, maxShift, maxShift + n) < 0.03 && share(line) < 0.03) return { matched: false, offsetS: 0, confidence: 0, speed: 1, reason: 'no_cues' };
    const { offsetS, confidence, speed } = bestTiming(speech, cues, from, maxShift, speeds);
    const matched = confidence >= MIN_CONFIDENCE;
    return matched ? { matched, offsetS, confidence, speed } : { matched, offsetS, confidence, speed: 1, reason: 'unclear' };
  })().finally(() => running.delete(key));
  running.set(key, job);
  return job;
}
