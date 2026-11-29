import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { items, libraries, mediaFiles, mediaStreams, type MediaStream } from '../src/db/schema';
import { bestOffset, bestTiming, cueFrames, DRIFT_SPEEDS, FRAME_S, MIN_CONFIDENCE, parseCueTimes, RATE, syncSubtitle, voicedFrames } from '../src/playback/subsync';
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
function speechPcm(totalS: number, spans: [number, number][], seed: number): Int16Array {
  const r = rng(seed);
  const pcm = new Int16Array(Math.round(totalS * RATE));
  for (let i = 0; i < pcm.length; i++) pcm[i] = Math.round((r() - 0.5) * 120);
  for (const [a, b] of spans) {
    for (let i = Math.round(a * RATE); i < Math.min(pcm.length, Math.round(b * RATE)); i++) {
      pcm[i] = pcm[i]! + Math.round(Math.sin((2 * Math.PI * 1000 * i) / RATE) * 9000);
    }
  }
  return pcm;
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

  beforeAll(async () => {
    env = await createTestEnv();
    const spans = lines(TOTAL, 11);
    // The speech, as a WAV file (stored losslessly below: AAC's encoder delay would shift it).
    const pcm = speechPcm(TOTAL, spans, 5);
    const wav = Buffer.alloc(44 + pcm.length * 2);
    wav.write('RIFF', 0);
    wav.writeUInt32LE(36 + pcm.length * 2, 4);
    wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(RATE, 24);
    wav.writeUInt32LE(RATE * 2, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(pcm.length * 2, 40);
    for (let i = 0; i < pcm.length; i++) wav.writeInt16LE(pcm[i]!, 44 + i * 2);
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
    const lib = env.ctx.db.insert(libraries).values({ name: 'Films', type: 'movies', paths: [env.dir] }).returning().get();
    const item = env.ctx.db.insert(items).values({ libraryId: lib.id, kind: 'movie', title: 'Talk', sortTitle: 'Talk' }).returning().get();
    const file = env.ctx.db.insert(mediaFiles).values({ libraryId: lib.id, itemId: item.id, path: mkv, size: 1, mtime: 1, probeState: 'done', duration: TOTAL }).returning().get();
    sub = env.ctx.db.insert(mediaStreams).values({ fileId: file.id, idx: 1, type: 'subtitle', codec: 'subrip', language: 'eng' }).returning().get();
  });
  afterAll(() => env.close());

  it('finds the delay from the audio and the embedded track', async () => {
    const r = await syncSubtitle(env.ctx, { input: mkv, audioIndex: 0, subtitle: sub, positionS: 90, durationS: TOTAL });
    expect(r.matched).toBe(true);
    expect(Math.abs(r.offsetS + LATE)).toBeLessThanOrEqual(0.05);
  }, 60_000);
});
