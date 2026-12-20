import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { fingerprint, introFromChapters, POINT_S, recapFromChapters, sharedSegment } from '../src/library/intro';

const cfg = loadConfig();
const hasChromaprint = (() => {
  const r = spawnSync(cfg.ffmpegPath, ['-hide_banner', '-muxers'], { encoding: 'utf8' });
  return r.status === 0 && /chromaprint/.test(r.stdout);
})();

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s;
  };
}

describe('introFromChapters', () => {
  it('uses an intro/opening chapter near the start', () => {
    expect(introFromChapters([{ start: 0, end: 62, title: 'Cold open' }, { start: 62, end: 121, title: 'Opening Credits' }, { start: 121, end: 2400, title: 'Episode' }])).toEqual({ start: 62, end: 121 });
    expect(introFromChapters([{ start: 0, end: 30, title: 'Intro' }])).toEqual({ start: 0, end: 30 });
  });
  it('ignores other chapters, late ones and implausible lengths', () => {
    expect(introFromChapters([{ start: 0, end: 600, title: 'Chapter 1' }])).toBeNull();
    expect(introFromChapters([{ start: 1500, end: 1530, title: 'Intro' }])).toBeNull();
    expect(introFromChapters([{ start: 0, end: 900, title: 'Intro' }])).toBeNull();
    expect(introFromChapters(null)).toBeNull();
  });
});

describe('recapFromChapters', () => {
  it('uses a Recap or Previously on chapter near the start', () => {
    expect(recapFromChapters([{ start: 0, end: 45, title: 'Previously on Lost' }, { start: 45, end: 90, title: 'Intro' }])).toEqual({ start: 0, end: 45 });
    expect(recapFromChapters([{ start: 0, end: 30, title: 'Recap' }])).toEqual({ start: 0, end: 30 });
    expect(recapFromChapters([{ start: 0, end: 30, title: 'Intro' }])).toBeNull();
    expect(recapFromChapters([{ start: 2000, end: 2030, title: 'Recap' }])).toBeNull();
  });
});

describe('sharedSegment', () => {
  const theme = (n: number, r: () => number) => Array.from({ length: n }, r);

  it('finds a 40 s theme at different offsets in two episodes', () => {
    const t = theme(Math.round(40 / POINT_S), rng(7));
    const noiseA = rng(1);
    const noiseB = rng(2);
    const a = new Uint32Array([...theme(Math.round(60 / POINT_S), noiseA), ...t, ...theme(Math.round(200 / POINT_S), noiseA)]);
    // Episode B: shorter cold open; another encode flips a few bits in a third of the
    // theme's points, and a sound effect wrecks every 50th.
    const tb = t.map((v, i) => (i % 50 === 0 ? (v ^ 0xffff0000) >>> 0 : i % 3 === 0 ? (v ^ 0b101) >>> 0 : v));
    const b = new Uint32Array([...theme(Math.round(15 / POINT_S), noiseB), ...tb, ...theme(Math.round(200 / POINT_S), noiseB)]);
    const seg = sharedSegment(a, b)!;
    expect(seg).not.toBeNull();
    expect(seg.a.start).toBeCloseTo(60, 0);
    expect(seg.a.end).toBeCloseTo(100, 0);
    expect(seg.b.start).toBeCloseTo(15, 0);
    expect(seg.b.end).toBeCloseTo(55, 0);
  });

  it('returns null when nothing is shared or the overlap is too short', () => {
    const a = new Uint32Array(theme(3000, rng(3)));
    const b = new Uint32Array(theme(3000, rng(4)));
    expect(sharedSegment(a, b)).toBeNull();
    const t = theme(Math.round(8 / POINT_S), rng(9));
    expect(sharedSegment(new Uint32Array([...theme(500, rng(5)), ...t]), new Uint32Array([...t, ...theme(500, rng(6))]))).toBeNull();
  });
});

describe.skipIf(!hasChromaprint)('fingerprint (ffmpeg chromaprint)', () => {
  it('finds the shared theme in two generated episodes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opex-intro-'));
    try {
      // A melody ("theme") between different noise beds: 20 s / 8 s cold opens.
      const melody = "aevalsrc='0.4*sin(2*PI*(220+55*mod(floor(t*3)\\,7))*t)+0.2*sin(2*PI*(330+40*mod(floor(t*2)\\,5))*t)':s=44100:d=30";
      const make = (name: string, pre: number, seed: number) => {
        const out = path.join(dir, name);
        const r = spawnSync(cfg.ffmpegPath, [
          '-hide_banner', '-loglevel', 'error', '-y',
          '-f', 'lavfi', '-i', `anoisesrc=d=${pre}:c=pink:seed=${seed}:a=0.3,aformat=sample_rates=44100:channel_layouts=mono`,
          '-f', 'lavfi', '-i', melody,
          '-f', 'lavfi', '-i', `anoisesrc=d=30:c=brown:seed=${seed + 10}:a=0.3,aformat=sample_rates=44100:channel_layouts=mono`,
          '-filter_complex', '[0][1][2]concat=n=3:v=0:a=1',
          '-c:a', 'aac', '-b:a', '128k', out,
        ]);
        expect(r.status, r.stderr?.toString()).toBe(0);
        return out;
      };
      const a = make('a.m4a', 20, 1);
      const b = make('b.m4a', 8, 2);
      const ac = new AbortController();
      const [fa, fb] = await Promise.all([fingerprint(cfg.ffmpegPath, a, 80, ac.signal), fingerprint(cfg.ffmpegPath, b, 80, ac.signal)]);
      const seg = sharedSegment(fa, fb)!;
      expect(seg).not.toBeNull();
      expect(seg.a.start).toBeGreaterThan(17);
      expect(seg.a.start).toBeLessThan(23);
      expect(seg.b.start).toBeGreaterThan(5);
      expect(seg.b.start).toBeLessThan(11);
      expect(seg.a.end - seg.a.start).toBeGreaterThan(24);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
