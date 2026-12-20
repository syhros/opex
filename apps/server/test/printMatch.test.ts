import { describe, expect, it } from 'vitest';
import { findTemplate, groupCandidates, pickCredits, pickIntro, pickRecapAndIntro, sharedWith, splitFrames, templateFrom, videoStretches, type Candidate } from '../src/library/printMatch';
import { frameHashes, partSpan, POINT_S, VIDEO_STEP_S, type Prints } from '../src/library/prints';

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s;
  };
}
const audioRun = (s: number, seed: number) => {
  const r = rng(seed);
  return Array.from({ length: Math.round(s / POINT_S) }, r);
};
/** Random detailed frame hashes (never 0, which means "no detail"). */
const videoRun = (s: number, seed: number) => {
  const r = rng(seed);
  return Array.from({ length: Math.round(s / VIDEO_STEP_S) }, () => (BigInt(r() | 1) << 32n) | BigInt(r()));
};
/** Another encode: flip a couple of bits in some frames. */
const reencode = (v: bigint[]) => v.map((h, i) => (i % 3 === 0 ? h ^ 0b101n : h));

/** Head prints: `pre` s of the episode's own material, the shared parts, then its own again. */
function episode(seed: number, pre: number, shared: { audio?: number[]; video?: bigint[] }, total = 300): Prints {
  const sharedA = shared.audio ?? [];
  const sharedV = shared.video ?? [];
  const audio = [...audioRun(pre, seed), ...sharedA];
  audio.push(...audioRun(total - audio.length * POINT_S, seed + 1));
  const video = [...videoRun(pre, seed + 2), ...sharedV];
  video.push(...videoRun(total - video.length * VIDEO_STEP_S, seed + 3));
  return { startS: 0, audio: new Uint32Array(audio), video: BigUint64Array.from(video) };
}

describe('frame hashes', () => {
  it('reads 9×8 grey frames into 64-bit difference hashes', () => {
    const raw = new Uint8Array(72 * 2);
    // Frame 0: each row falls left to right (every pixel brighter than its right neighbour): all ones.
    for (let y = 0; y < 8; y++) for (let x = 0; x < 9; x++) raw[y * 9 + x] = 200 - x * 10;
    // Frame 1: one grey level: no detail.
    raw.fill(90, 72);
    const h = frameHashes(raw);
    expect(h.length).toBe(2);
    expect(h[0]).toBe(0xffffffffffffffffn);
    expect(h[1]).toBe(0n);
  });

  it('splits the file into a head and a tail', () => {
    expect(partSpan('head', 2700)).toEqual({ fromS: 0, durS: 600 });
    expect(partSpan('tail', 2700)).toEqual({ fromS: 2400, durS: 300 });
    expect(partSpan('head', 1200)).toEqual({ fromS: 0, durS: 400 });
    expect(partSpan('tail', 1200)).toEqual({ fromS: 900, durS: 300 });
  });
});

describe('shared stretches', () => {
  it('finds a 6 s title card that sound matching would miss', () => {
    const card = videoRun(6, 77);
    const a = episode(1, 120, { video: card });
    const b = episode(10, 45, { video: reencode(card) });
    const s = videoStretches(splitFrames(a.video!), splitFrames(b.video!), 4, 150);
    expect(s).toHaveLength(1);
    expect(s[0]!.a.start).toBeCloseTo(120, 0);
    expect(s[0]!.b.start).toBeCloseTo(45, 0);
    expect(s[0]!.a.end - s[0]!.a.start).toBeCloseTo(6, 0);
  });

  it('keeps every shared stretch, and drops a short ident at the very start', () => {
    const ident = videoRun(8, 5);
    const card = videoRun(10, 6);
    const own = (seed: number, s: number) => videoRun(s, seed);
    const a: Prints = { startS: 0, audio: null, video: BigUint64Array.from([...ident, ...own(1, 100), ...card, ...own(2, 100)]) };
    const b: Prints = { startS: 0, audio: null, video: BigUint64Array.from([...ident, ...own(3, 60), ...card, ...own(4, 100)]) };
    expect(videoStretches(splitFrames(a.video!), splitFrames(b.video!), 4, 150)).toHaveLength(2);
    const c = sharedWith(a, b, 1);
    expect(c).toHaveLength(1);
    expect(c[0]!.start).toBeCloseTo(108, 0);
  });

  it('places tail stretches in file time', () => {
    const credits = audioRun(40, 9);
    const a = { ...episode(1, 200, { audio: credits }), startS: 2400 };
    const b = { ...episode(20, 150, { audio: credits }), startS: 2300 };
    const c = sharedWith(a, b, 1).filter((x) => x.kind === 'audio');
    expect(c[0]!.start).toBeCloseTo(2600, 0);
  });
});

describe('deciding', () => {
  const cand = (start: number, end: number, kind: 'audio' | 'video', w: number): Candidate => ({ start, end, kind, with: w });

  it('takes sound and picture agreeing, and spans both', () => {
    const found = groupCandidates([cand(60, 100, 'audio', 1), cand(70, 76, 'video', 1)]);
    expect(found).toEqual([{ start: 60, end: 100, source: 'audio+video', support: 1 }]);
  });

  it('needs picture-only stretches in two neighbours (a recap shares picture with one)', () => {
    expect(groupCandidates([cand(200, 230, 'video', 1)])).toEqual([]);
    const two = groupCandidates([cand(200, 207, 'video', 1), cand(200.5, 207, 'video', 2)]);
    expect(two).toHaveLength(1);
    expect(two[0]!.source).toBe('video');
    expect(two[0]!.support).toBe(2);
  });

  it('joins credits that each neighbour shares a few seconds apart, only when asked', () => {
    // Wayne S1E2: a new song over each episode's credits, so only the picture matches, and the
    // names on screen line up with each neighbour at a slightly different point of the roll.
    const wayne = [cand(1926, 1935, 'video', 1), cand(1931, 1940, 'video', 3)];
    expect(groupCandidates(wayne)).toEqual([]);
    const joined = groupCandidates(wayne, { startsWithinS: 10 });
    expect(joined).toHaveLength(1);
    expect(joined[0]!.support).toBe(2);
    expect(joined[0]!.start).toBeGreaterThanOrEqual(1926);
    // Stretches that don't touch stay apart.
    expect(groupCandidates([cand(1926, 1935, 'video', 1), cand(1936, 1945, 'video', 3)], { startsWithinS: 10 })).toEqual([]);
  });

  it('prefers the intro most episodes share, and the earliest credits', () => {
    const found = groupCandidates([cand(300, 330, 'audio', 1), cand(60, 66, 'video', 1), cand(60, 66, 'video', 2), cand(60, 66, 'video', 3)]);
    expect(pickIntro(found)!.start).toBe(60);
    expect(pickCredits(groupCandidates([cand(2650, 2700, 'audio', 1), cand(2600, 2640, 'audio', 1)]))!.start).toBe(2600);
  });

  it('splits a montage at the top from a later title sequence: recap, then intro (D9)', () => {
    // Under the Dome S3 E5: the same 30 s at 0 in every episode (sound and picture), then the 8 s title card after the cold open.
    const found = groupCandidates([
      cand(0, 23, 'audio', 1), cand(2, 30, 'video', 1), cand(0, 29, 'audio', 2), cand(2, 30, 'video', 2), cand(0, 17, 'audio', 3),
      cand(164, 172, 'video', 2), cand(164.5, 172, 'video', 3), cand(164.5, 172, 'video', 4),
    ]);
    const r = pickRecapAndIntro(found);
    expect(r.recap).toMatchObject({ start: 0, end: 30 });
    expect(r.intro!.start).toBeCloseTo(164.5, 0);
  });

  it('finds no recap when the intro is the only shared stretch, or sits later', () => {
    const theme = groupCandidates([cand(0, 40, 'audio', 1), cand(0, 40, 'video', 1), cand(0, 40, 'audio', 2)]);
    expect(pickRecapAndIntro(theme)).toMatchObject({ recap: null, intro: { start: 0 } });
    // Cold open first, then the theme, then a recurring card: the theme is the intro, no recap.
    const later = groupCandidates([cand(90, 130, 'audio', 1), cand(90, 130, 'video', 1), cand(200, 208, 'video', 1), cand(200, 208, 'video', 2)]);
    expect(pickRecapAndIntro(later)).toMatchObject({ recap: null, intro: { start: 90 } });
    // A second shared stretch right after the first (no cold open between) isn't a title sequence.
    const close = groupCandidates([cand(0, 30, 'audio', 1), cand(0, 30, 'video', 1), cand(35, 43, 'video', 1), cand(35, 43, 'video', 2)]);
    expect(pickRecapAndIntro(close).recap).toBeNull();
  });
});

describe('finding a marked stretch in other episodes', () => {
  it('finds the marked intro by its picture and its sound', () => {
    const card = videoRun(7, 41);
    const theme = audioRun(7, 42);
    const marked = episode(1, 200, { video: card, audio: theme });
    const t = templateFrom(marked, { start: 200, end: 207 });
    const other = episode(20, 95, { video: reencode(card), audio: theme });
    const r = findTemplate(t, other)!;
    expect(r).not.toBeNull();
    expect(r.start).toBeCloseTo(95, 0);
    expect(r.end).toBeCloseTo(102, 0);
    // An episode without it.
    expect(findTemplate(t, episode(30, 50, {}))).toBeNull();
  });
});
