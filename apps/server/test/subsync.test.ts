import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { items, libraries, mediaFiles, mediaStreams, type MediaStream } from '../src/db/schema';
import {
  bestOffset,
  bestTiming,
  cueFrames,
  DRIFT_SPEEDS,
  FRAME_S,
  hasCentre,
  MIN_CONFIDENCE,
  parseCueTimes,
  planWindows,
  RATE,
  syncSubtitle,
  timingFromWindows,
  voicedFrames,
  WINDOW_S,
} from '../src/playback/subsync';
import { createTestEnv, type TestEnv } from './helpers';

const cfg = loadConfig();
const hasFfmpeg = spawnSync(cfg.ffmpegPath, ['-version']).status === 0;

/** Repeatable pseudo-random numbers in [0, 1). */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** Speech-like stretches: lines of 0.8–3 s with 0.5–4 s between them, over `totalS`. */
function lines(totalS: number, seed: number): [number, number][] {
  const r = rng(seed);
  const out: [number, number][] = [];
  let t = 1 + r() * 2;
  while (t < totalS - 4) {
    const len = 0.8 + r() * 2.2;
    out.push([t, t + len]);
    t += len + 0.5 + r() * 3.5;
  }
  return out;
}

/** 16 kHz mono with a 1 kHz tone during each line and faint noise everywhere else. */
function speechPcm(totalS: number, spans: [number, number][], seed: number, level = 9000): Int16Array {
  const r = rng(seed);
  const pcm = new Int16Array(Math.round(totalS * RATE));
  for (let i = 0; i < pcm.length; i++) pcm[i] = Math.round((r() - 0.5) * 120);
  for (const [a, b] of spans) {
    for (let i = Math.round(a * RATE); i < Math.min(pcm.length, Math.round(b * RATE)); i++) {
      pcm[i] = pcm[i]! + Math.round(Math.sin((2 * Math.PI * 1000 * i) / RATE) * level);
    }
  }
  return pcm;
}

/** A RIFF WAV of 16-bit samples, `channels` interleaved. */
function wavFile(channels: Int16Array[]): Buffer {
  const n = channels[0]!.length;
  const c = channels.length;
  const wav = Buffer.alloc(44 + n * c * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + n * c * 2, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(c, 22);
  wav.writeUInt32LE(RATE, 24);
  wav.writeUInt32LE(RATE * 2 * c, 28);
  wav.writeUInt16LE(2 * c, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(n * c * 2, 40);
  for (let i = 0; i < n; i++) for (let k = 0; k < c; k++) wav.writeInt16LE(channels[k]![i]!, 44 + (i * c + k) * 2);
  return wav;
}

const shifted = (spans: [number, number][], by: number): [number, number][] => spans.map(([a, b]) => [a + by, b + by]);

describe('subtitle auto-sync (matching)', () => {
  const TOTAL = 300;
  const M = Math.round(60 / FRAME_S);
  const spans = lines(TOTAL, 7);
  const speech = voicedFrames(speechPcm(TOTAL, spans, 3));

  it('marks the voiced stretches as speech', () => {
    const truth = cueFrames(spans, 0, speech.length);
    let agree = 0;
    for (let i = 0; i < speech.length; i++) agree += speech[i] === truth[i] ? 1 : 0;
    expect(agree / speech.length).toBeGreaterThan(0.95);
  });

  it('finds how far the subtitles are out, either way', () => {
    for (const late of [2.37, -4.8, 0, 31.5]) {
      // Subtitles `late` seconds after the speech: the fix is to show them `late` earlier.
      const cues = cueFrames(shifted(spans, late), -60, speech.length + 2 * M);
      const r = bestOffset(speech, cues, M);
      expect(r.offsetS, `late by ${late}`).toBeCloseTo(-late, 1);
      expect(r.confidence).toBeGreaterThanOrEqual(MIN_CONFIDENCE);
    }
  });

  it('finds a track timed for another frame rate, and how far out it is', () => {
    // A file timed for 25 fps on a 23.976 fps copy: every cue is at real time ÷ speed.
    const from = 3000;
    const real = lines(TOTAL, 21).map(([a, b]): [number, number] => [a + from, b + from]);
    const talk = voicedFrames(speechPcm(TOTAL, real.map(([a, b]) => [a - from, b - from]), 4));
    for (const speed of [25 / (24000 / 1001), 24 / 25]) {
      const cues = real.map(([a, b]): [number, number] => [(a - 1.2) / speed, (b - 1.2) / speed]);
      const r = bestTiming(talk, cues, from, M, DRIFT_SPEEDS);
      expect(r.speed, `speed ${speed}`).toBeCloseTo(speed, 6);
      expect(r.offsetS).toBeCloseTo(1.2, 1);
      expect(r.confidence).toBeGreaterThanOrEqual(MIN_CONFIDENCE);
    }
  });

  it('keeps the speed at 1 for a track that only needs shifting', () => {
    const cues = shifted(spans, 3.4);
    const r = bestTiming(speech, cues, 0, M, DRIFT_SPEEDS);
    expect(r.speed).toBe(1);
    expect(r.offsetS).toBeCloseTo(-3.4, 1);
  });

  it('is not confident when the subtitles belong to something else', () => {
    const other = cueFrames(lines(TOTAL + 120, 99), -60, speech.length + 2 * M);
    expect(bestOffset(speech, other, M).confidence).toBeLessThan(MIN_CONFIDENCE);
  });

  it('marks quiet speech after a loud scene (levels from the surrounding 30 s)', () => {
    // 120 s of loud noise (an action scene), then 180 s of quiet talk.
    const quiet = lines(180, 31).map(([a, b]): [number, number] => [a + 120, b + 120]);
    const pcm = speechPcm(300, quiet, 8, 400);
    const r = rng(2);
    for (let i = 0; i < 120 * RATE; i++) pcm[i] = Math.round((r() - 0.5) * 60000);
    const truth = cueFrames(quiet, 0, 30_000);
    const agree = (v: Uint8Array) => {
      let a = 0;
      for (let i = 13_000; i < 30_000; i++) a += v[i] === truth[i] ? 1 : 0;
      return a / 17_000;
    };
    expect(agree(voicedFrames(pcm, true))).toBeGreaterThan(0.9);
    expect(agree(voicedFrames(pcm, false))).toBeLessThan(0.75);
  });

  it('adds up several stretches of the file, and finds a drift across them', () => {
    const DUR = 2400;
    const plan = planWindows(1200, DUR, 3);
    const real = lines(DUR, 41);
    const speed = 25 / (24000 / 1001);
    const wins = plan.map((w) => ({
      fromS: w.fromS,
      speech: voicedFrames(speechPcm(w.durS, real.filter(([a]) => a >= w.fromS && a < w.fromS + w.durS).map(([a, b]) => [a - w.fromS, b - w.fromS]), 6)),
    }));
    const drifted = real.map(([a, b]): [number, number] => [(a + 2) / speed, (b + 2) / speed]);
    const r = timingFromWindows(wins, drifted, M, DRIFT_SPEEDS);
    expect(r.speed).toBeCloseTo(speed, 6);
    expect(r.offsetS).toBeCloseTo(-2, 1);
    expect(r.confidence).toBeGreaterThanOrEqual(MIN_CONFIDENCE);
    // Shift only, with the onset score switched off.
    const late = timingFromWindows(wins, shifted(real, 5.5), M, DRIFT_SPEEDS, false);
    expect(late.speed).toBe(1);
    expect(late.offsetS).toBeCloseTo(-5.5, 1);
  });

  it('plans where to listen', () => {
    // A short file: one stretch, the whole thing.
    expect(planWindows(100, 500, 3)).toEqual([{ fromS: 0, durS: 500 }]);
    // A film: three stretches adding up to WINDOW_S, one around the viewer, all apart and inside the file.
    const plan = planWindows(3000, 6000, 3);
    expect(plan).toHaveLength(3);
    expect(plan.reduce((s, w) => s + w.durS, 0)).toBeCloseTo(WINDOW_S);
    expect(plan.some((w) => w.fromS <= 3000 && w.fromS + w.durS >= 3000)).toBe(true);
    for (let i = 1; i < plan.length; i++) expect(plan[i]!.fromS).toBeGreaterThanOrEqual(plan[i - 1]!.fromS + plan[i - 1]!.durS);
    for (const w of plan) expect(w.fromS + w.durS).toBeLessThanOrEqual(6000);
    // Near the end: the viewer's stretch still fits.
    const end = planWindows(5990, 6000, 3);
    expect(end.at(-1)!.fromS + end.at(-1)!.durS).toBeLessThanOrEqual(6000);
  });

  it('knows which layouts have a centre channel', () => {
    expect(hasCentre('5.1(side)', 6)).toBe(true);
    expect(hasCentre('7.1', 8)).toBe(true);
    expect(hasCentre('3.0', 3)).toBe(true);
    expect(hasCentre('stereo', 2)).toBe(false);
    expect(hasCentre('mono', 1)).toBe(false);
    expect(hasCentre(null, 6)).toBe(true);
    expect(hasCentre(null, 2)).toBe(false);
  });

  it('reads cue times from WebVTT', () => {
    expect(parseCueTimes('WEBVTT\n\n00:01.500 --> 00:03.250\nhi\n\n1:02:03.000 --> 1:02:04,500 line:90%\nyo\n')).toEqual([
      [1.5, 3.25],
      [3723, 3724.5],
    ]);
  });
});

describe.skipIf(!hasFfmpeg)('subtitle auto-sync on a real file (ffmpeg)', () => {
  const TOTAL = 200;
  const LATE = 1.7;
  let env: TestEnv;
  let sub: MediaStream;
  let mkv: string;
  let sub51: MediaStream;
  let mkv51: string;

  beforeAll(async () => {
    env = await createTestEnv();
    const spans = lines(TOTAL, 11);
    // The speech, as a WAV file (stored losslessly below: AAC's encoder delay would shift it).
    const pcm = speechPcm(TOTAL, spans, 5);
    const wav = wavFile([pcm]);
    const wavPath = path.join(env.dir, 'speech.wav');
    fs.writeFileSync(wavPath, wav);
    // Subtitles that come up 1.7 s after each line is spoken.
    const t = (s: number) => {
      const ms = Math.round(s * 1000);
      const p = (n: number, w = 2) => String(n).padStart(w, '0');
      return `${p(Math.floor(ms / 3_600_000))}:${p(Math.floor(ms / 60_000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
    };
    const srt = path.join(env.dir, 'late.srt');
    fs.writeFileSync(srt, shifted(spans, LATE).map(([a, b], i) => `${i + 1}\n${t(a)} --> ${t(b)}\nline ${i + 1}\n`).join('\n'));
    mkv = path.join(env.dir, 'talk.mkv');
    const r = spawnSync(cfg.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', '-i', wavPath, '-i', srt, '-map', '0:a', '-map', '1:s', '-c:a', 'flac', '-c:s', 'srt', mkv]);
    expect(r.status, r.stderr?.toString()).toBe(0);
    // The same talk in the centre of a 5.1 track, under loud noise on every other channel.
    const noise = (seed: number) => {
      const rn = rng(seed);
      return Int16Array.from({ length: pcm.length }, () => Math.round((rn() - 0.5) * 50000));
    };
    const wav51 = path.join(env.dir, 'surround.wav');
    fs.writeFileSync(wav51, wavFile([noise(1), noise(2), pcm, noise(3), noise(4), noise(5)]));
    mkv51 = path.join(env.dir, 'surround.mkv');
    const r51 = spawnSync(cfg.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', '-channel_layout', '5.1', '-i', wav51, '-i', srt, '-map', '0:a', '-map', '1:s', '-c:a', 'flac', '-c:s', 'srt', mkv51]);
    expect(r51.status, r51.stderr?.toString()).toBe(0);
    const lib = env.ctx.db.insert(libraries).values({ name: 'Films', type: 'movies', paths: [env.dir] }).returning().get();
    const item = env.ctx.db.insert(items).values({ libraryId: lib.id, kind: 'movie', title: 'Talk', sortTitle: 'Talk' }).returning().get();
    const file = env.ctx.db.insert(mediaFiles).values({ libraryId: lib.id, itemId: item.id, path: mkv, size: 1, mtime: 1, probeState: 'done', duration: TOTAL }).returning().get();
    sub = env.ctx.db.insert(mediaStreams).values({ fileId: file.id, idx: 1, type: 'subtitle', codec: 'subrip', language: 'eng' }).returning().get();
    const file51 = env.ctx.db.insert(mediaFiles).values({ libraryId: lib.id, itemId: item.id, path: mkv51, size: 1, mtime: 1, probeState: 'done', duration: TOTAL }).returning().get();
    env.ctx.db.insert(mediaStreams).values({ fileId: file51.id, idx: 0, type: 'audio', codec: 'flac', channels: 6, channelLayout: '5.1' }).run();
    sub51 = env.ctx.db.insert(mediaStreams).values({ fileId: file51.id, idx: 1, type: 'subtitle', codec: 'subrip', language: 'eng' }).returning().get();
  });
  afterAll(() => env.close());

  it('finds the delay from the audio and the embedded track', async () => {
    const r = await syncSubtitle(env.ctx, { input: mkv, audioIndex: 0, subtitle: sub, positionS: 90, durationS: TOTAL });
    expect(r.matched).toBe(true);
    expect(Math.abs(r.offsetS + LATE)).toBeLessThanOrEqual(0.05);
  }, 60_000);

  it('listens to the centre channel of 5.1 audio', async () => {
    const r = await syncSubtitle(env.ctx, { input: mkv51, audioIndex: 0, subtitle: sub51, positionS: 90, durationS: TOTAL });
    expect(r.matched).toBe(true);
    expect(Math.abs(r.offsetS + LATE)).toBeLessThanOrEqual(0.05);
  }, 60_000);
});
