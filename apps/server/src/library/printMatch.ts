/**
 * Comparing episode prints (see prints.ts): stretches of sound or picture two episodes share,
 * how they add up to an intro or credits, and finding a hand-marked stretch in other episodes.
 * Everything here is plain arithmetic on stored prints: no files are read.
 */
import { POINT_S, VIDEO_STEP_S, type Prints } from './prints';

export interface Range {
  start: number;
  end: number;
}

/** A stretch two prints share: where it is in each (seconds from the start of each print). */
export interface Shared {
  a: Range;
  b: Range;
}

export function popcount(n: number): number {
  n -= (n >>> 1) & 0x55555555;
  n = (n & 0x33333333) + ((n >>> 2) & 0x33333333);
  return (((n + (n >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

// ── Audio ───────────────────────────────────────────────────────────────

/** Two fingerprint points "match" when their 32-bit values differ in at most this many bits. */
const AUDIO_BITS = 6;
/** Gaps up to this long inside a shared stretch are bridged (a sound effect over the theme). */
const AUDIO_GAP_S = 3.5;
/** A matching point must sit in a window (this wide) where at least AUDIO_DENSITY of points match. */
const AUDIO_WINDOW_S = 2;
const AUDIO_DENSITY = 0.6;

/**
 * Every stretch of sound two fingerprints share, between `minS` and `maxS` long. Candidate
 * alignments come from exact value hits (an inverted index of `b`); each is walked, keeping the
 * runs of near-identical points (gaps up to AUDIO_GAP_S bridged). Overlapping runs from
 * different alignments keep the longest.
 */
export function audioStretches(a: Uint32Array, b: Uint32Array, minS: number, maxS: number): Shared[] {
  if (a.length < 10 || b.length < 10) return [];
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
  const maxGap = Math.round(AUDIO_GAP_S / POINT_S);
  const half = Math.round(AUDIO_WINDOW_S / POINT_S / 2);
  const runs: { start: number; end: number; shift: number }[] = [];
  for (const shift of shifts) {
    const from = Math.max(0, shift);
    const to = Math.min(a.length, b.length + shift);
    if (to - from < 2) continue;
    // Prefix sums of near-identical points: a point only counts inside a dense stretch, so
    // the odd chance match in unrelated audio can't chain a run together.
    const sums = new Int32Array(to - from + 1);
    for (let i = from; i < to; i++) sums[i - from + 1] = sums[i - from]! + (popcount((a[i]! ^ b[i - shift]!) >>> 0) <= AUDIO_BITS ? 1 : 0);
    let runStart = -1;
    let lastHit = -1;
    const close = () => {
      if (runStart >= 0) runs.push({ start: runStart, end: lastHit, shift });
    };
    for (let i = from; i < to; i++) {
      if (sums[i - from + 1]! - sums[i - from]! !== 1) continue;
      const lo = Math.max(from, i - half);
      const hi = Math.min(to - 1, i + half);
      if (sums[hi - from + 1]! - sums[lo - from]! < AUDIO_DENSITY * (hi - lo + 1)) continue;
      if (runStart >= 0 && i - lastHit > maxGap) {
        close();
        runStart = -1;
      }
      if (runStart < 0) runStart = i;
      lastHit = i;
    }
    close();
  }
  return keepLongest(
    runs.map((r) => ({ start: r.start * POINT_S, len: (r.end - r.start + 1) * POINT_S, shift: r.shift * POINT_S })),
    minS,
    maxS,
  );
}

/** Runs (start and length in a, b = a − shift) → non-overlapping stretches within the length limits, longest first. */
function keepLongest(runs: { start: number; len: number; shift: number }[], minS: number, maxS: number): Shared[] {
  const out: Shared[] = [];
  for (const r of runs.filter((x) => x.len >= minS && x.len <= maxS).sort((x, y) => y.len - x.len)) {
    const a = { start: r.start, end: r.start + r.len };
    if (out.some((o) => o.a.start < a.end && a.start < o.a.end)) continue;
    out.push({ a, b: { start: a.start - r.shift, end: a.end - r.shift } });
  }
  return out;
}

// ── Picture ─────────────────────────────────────────────────────────────

/** Frame hashes split into two 32-bit halves (fast to compare); a flat frame is 0/0. */
export interface Frames {
  hi: Uint32Array;
  lo: Uint32Array;
}

export function splitFrames(v: BigUint64Array): Frames {
  const hi = new Uint32Array(v.length);
  const lo = new Uint32Array(v.length);
  for (let i = 0; i < v.length; i++) {
    hi[i] = Number(v[i]! >> 32n);
    lo[i] = Number(v[i]! & 0xffffffffn);
  }
  return { hi, lo };
}

const flat = (f: Frames, i: number) => f.hi[i] === 0 && f.lo[i] === 0;
/** Bits two frames differ in, or 64 if either has no detail. */
function frameDistance(a: Frames, i: number, b: Frames, j: number): number {
  if (flat(a, i) || flat(b, j)) return 64;
  return popcount((a.hi[i]! ^ b.hi[j]!) >>> 0) + popcount((a.lo[i]! ^ b.lo[j]!) >>> 0);
}

/** Frames this close vote for an alignment… */
const VOTE_BITS = 6;
/** …and frames this close count as the same picture along it. */
const SAME_BITS = 8;
/** Gaps up to this long inside a shared stretch are bridged (a cut to black, a flash). */
const VIDEO_GAP_S = 3;

/** Every stretch of picture two sets of frame hashes share, between `minS` and `maxS` long. */
export function videoStretches(a: Frames, b: Frames, minS: number, maxS: number): Shared[] {
  const n = a.hi.length;
  const m = b.hi.length;
  if (n < 4 || m < 4) return [];
  const votes = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    if (flat(a, i)) continue;
    for (let j = 0; j < m; j++) if (frameDistance(a, i, b, j) <= VOTE_BITS) votes.set(i - j, (votes.get(i - j) ?? 0) + 1);
  }
  const shifts = [...votes.entries()]
    .filter(([, c]) => c >= 3)
    .sort((x, y) => y[1] - x[1])
    .slice(0, 30)
    .map(([s]) => s);
  const maxGap = Math.round(VIDEO_GAP_S / VIDEO_STEP_S);
  const runs: { start: number; len: number; shift: number }[] = [];
  for (const shift of shifts) {
    let runStart = -1;
    let last = -1;
    let hits = 0;
    const close = () => {
      // A run needs most of its frames to match (a held still frame can't stretch one out).
      const frames = last - runStart + 1;
      if (runStart >= 0 && hits >= 0.5 * frames) runs.push({ start: runStart * VIDEO_STEP_S, len: frames * VIDEO_STEP_S, shift: shift * VIDEO_STEP_S });
    };
    for (let i = Math.max(0, shift); i < Math.min(n, m + shift); i++) {
      if (frameDistance(a, i, b, i - shift) > SAME_BITS) continue;
      if (runStart >= 0 && i - last > maxGap) {
        close();
        runStart = -1;
      }
      if (runStart < 0) {
        runStart = i;
        hits = 0;
      }
      hits++;
      last = i;
    }
    close();
  }
  return keepLongest(runs, minS, maxS);
}

// ── Putting it together ─────────────────────────────────────────────────

export const AUDIO_MIN_S = 15;
export const VIDEO_MIN_S = 4;
export const MAX_MARKER_S = 150;
/** Shared picture this early and this short is a channel or studio ident, not the intro. */
const IDENT_S = 15;

export interface Candidate extends Range {
  kind: 'audio' | 'video';
  /** Which neighbouring episode it was shared with. */
  with: number;
}

/** Stretches (in seconds of the file) that the episode's prints share with a neighbour's. */
export function sharedWith(mine: Prints, theirs: Prints, neighbour: number, opts: { videoMinS?: number; skipIdents?: boolean } = {}): Candidate[] {
  const out: Candidate[] = [];
  if (mine.audio && theirs.audio) {
    for (const s of audioStretches(mine.audio, theirs.audio, AUDIO_MIN_S, MAX_MARKER_S)) {
      out.push({ start: mine.startS + s.a.start, end: mine.startS + s.a.end, kind: 'audio', with: neighbour });
    }
  }
  if (mine.video && theirs.video) {
    for (const s of videoStretches(splitFrames(mine.video), splitFrames(theirs.video), opts.videoMinS ?? VIDEO_MIN_S, MAX_MARKER_S)) {
      const c = { start: mine.startS + s.a.start, end: mine.startS + s.a.end };
      if (opts.skipIdents !== false && c.start < IDENT_S && c.end - c.start < IDENT_S) continue;
      out.push({ ...c, kind: 'video', with: neighbour });
    }
  }
  return out;
}

export interface Found extends Range {
  source: 'audio' | 'video' | 'audio+video';
  /** How many neighbouring episodes share it. */
  support: number;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((x, y) => x - y);
  return s[Math.floor((s.length - 1) / 2)]!;
};

/**
 * Group the candidates that cover the same part of the episode, and keep the groups that are
 * believable: sound and picture agreeing, or the same stretch shared with two or more
 * neighbours, or a long shared sound with one (a theme tune). Picture shared with one
 * neighbour alone isn't enough: a "previously on" recap shares picture with the last episode.
 */
export function groupCandidates(cands: Candidate[], opts: { startsWithinS?: number } = {}): Found[] {
  const groups: { members: Candidate[]; start: number; end: number }[] = [];
  for (const c of [...cands].sort((x, y) => y.end - y.start - (x.end - x.start))) {
    const g = groups.find((g) => {
      const overlap = Math.min(g.end, c.end) - Math.max(g.start, c.start);
      if (overlap >= 0.5 * Math.min(g.end - g.start, c.end - c.start)) return true;
      // Credits: each neighbour shares a different few seconds of the same roll (the names change).
      return opts.startsWithinS != null && overlap > 0 && Math.abs(c.start - g.start) <= opts.startsWithinS;
    });
    if (g) {
      g.members.push(c);
      g.start = Math.min(g.start, c.start);
      g.end = Math.max(g.end, c.end);
    } else groups.push({ members: [c], start: c.start, end: c.end });
  }
  const out: Found[] = [];
  for (const g of groups) {
    const audio = g.members.filter((m) => m.kind === 'audio');
    const video = g.members.filter((m) => m.kind === 'video');
    const support = new Set(g.members.map((m) => m.with)).size;
    if (!(audio.length && video.length) && support < 2 && !audio.length) continue;
    // Typical bounds of each kind; sound and picture together cover the union (a theme with a title card in it).
    const parts = [audio, video].filter((x) => x.length).map((x) => ({ start: median(x.map((m) => m.start)), end: median(x.map((m) => m.end)) }));
    const start = Math.min(...parts.map((p) => p.start));
    const end = Math.min(start + MAX_MARKER_S, Math.max(...parts.map((p) => p.end)));
    out.push({ start, end, source: audio.length && video.length ? 'audio+video' : audio.length ? 'audio' : 'video', support });
  }
  return out;
}

/** The intro among the believable groups: sound and picture first, then the most shared, then the longest. */
export function pickIntro(found: Found[]): Found | null {
  const score = (f: Found) => (f.source === 'audio+video' ? 100 : 0) + f.support * 10 + (f.end - f.start) / 30;
  return found.reduce<Found | null>((best, f) => (!best || score(f) > score(best) ? f : best), null);
}

/**
 * The intro, and a recap before it when the head has two separate shared stretches (D9): one
 * from the very start (a "previously on" montage, the same every week) and, after a cold open,
 * a second one shared with two or more neighbours (the title sequence). The first is the recap,
 * the second the intro. Otherwise it's pickIntro's choice and no recap.
 */
export function pickRecapAndIntro(found: Found[]): { recap: Found | null; intro: Found | null } {
  const best = pickIntro(found);
  if (!best || best.start > RECAP_STARTS_BY_S) return { recap: null, intro: best };
  const title = found
    .filter((f) => f !== best && f.support >= 2 && f.start >= best.end + RECAP_GAP_S)
    .sort((a, b) => a.start - b.start)[0];
  return title ? { recap: best, intro: title } : { recap: null, intro: best };
}
/** A recap starts at the top of the episode (allowing a second or two of black or a logo). */
const RECAP_STARTS_BY_S = 5;
/** …and a cold open of at least this long sits between it and the title sequence. */
const RECAP_GAP_S = 20;

/** Where the credits start: the earliest believable shared stretch of the tail. */
export function pickCredits(found: Found[]): Found | null {
  return found.reduce<Found | null>((best, f) => (!best || f.start < best.start ? f : best), null);
}

// ── Finding a marked stretch in other episodes ──────────────────────────

/** The marked stretch of one episode's prints, to look for in others. */
export interface Template {
  audio: Uint32Array | null;
  video: Frames | null;
  lengthS: number;
}

export function templateFrom(p: Prints, range: Range): Template {
  const rel = { start: range.start - p.startS, end: range.end - p.startS };
  const audio = p.audio ? p.audio.slice(Math.max(0, Math.round(rel.start / POINT_S)), Math.round(rel.end / POINT_S)) : null;
  const video = p.video ? splitFrames(p.video.slice(Math.max(0, Math.round(rel.start / VIDEO_STEP_S)), Math.round(rel.end / VIDEO_STEP_S))) : null;
  return { audio: audio && audio.length >= 8 ? audio : null, video: video && video.hi.length >= 4 ? video : null, lengthS: range.end - range.start };
}

/** Share of the template's points that must match for it to count as found. */
const AUDIO_FOUND = 0.35;
const VIDEO_FOUND = 0.5;

/** Where the template best fits in another episode's prints, if it's there. */
export function findTemplate(t: Template, p: Prints): (Range & { score: number }) | null {
  let best: (Range & { score: number }) | null = null;
  const consider = (startRel: number, score: number) => {
    if (!best || score > best.score) best = { start: p.startS + startRel, end: p.startS + startRel + t.lengthS, score };
  };
  if (t.audio && p.audio && p.audio.length >= t.audio.length) {
    const ta = t.audio;
    const pa = p.audio;
    let top = 0;
    let at = -1;
    for (let s = 0; s + ta.length <= pa.length; s++) {
      let hits = 0;
      for (let i = 0; i < ta.length; i++) if (popcount((ta[i]! ^ pa[s + i]!) >>> 0) <= AUDIO_BITS + 2) hits++;
      if (hits > top) {
        top = hits;
        at = s;
      }
    }
    const frac = top / ta.length;
    if (at >= 0 && frac >= AUDIO_FOUND) consider(at * POINT_S, frac / AUDIO_FOUND);
  }
  if (t.video && p.video && p.video.length >= t.video.hi.length) {
    const tv = t.video;
    const pv = splitFrames(p.video);
    const detail = tv.hi.reduce((n, _, i) => n + (flat(tv, i) ? 0 : 1), 0);
    if (detail >= 4) {
      let top = 0;
      let at = -1;
      for (let s = 0; s + tv.hi.length <= pv.hi.length; s++) {
        let hits = 0;
        for (let i = 0; i < tv.hi.length; i++) if (frameDistance(tv, i, pv, s + i) <= SAME_BITS + 2) hits++;
        if (hits > top) {
          top = hits;
          at = s;
        }
      }
      const frac = top / detail;
      if (at >= 0 && frac >= VIDEO_FOUND) consider(at * VIDEO_STEP_S, frac / VIDEO_FOUND);
    }
  }
  return best;
}
