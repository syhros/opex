import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { fileChecks, items, libraries, mediaFiles, mediaStreams } from '../src/db/schema';
import { BAD_RUN, checkFile, filesToCheck, findHoles, frameTimes, isBlack, judgeFrames, sampleOffsets } from '../src/services/fileCheck';
import { createTestEnv, type TestEnv } from './helpers';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'opex-filecheck-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
const MiB = 1024 * 1024;

/** A file of random bytes (like compressed video), with zeros from `zeroFrom` to `zeroTo` (MiB). */
function makeFile(name: string, sizeMiB: number, zeroFrom?: number, zeroTo?: number): string {
  const buf = crypto.randomBytes(sizeMiB * MiB);
  if (zeroFrom != null && zeroTo != null) buf.fill(0, zeroFrom * MiB, zeroTo * MiB);
  const p = path.join(tmp, name);
  fs.writeFileSync(p, buf);
  return p;
}

describe('blank stretches (zero bytes)', () => {
  it('spreads samples over the file, clear of its ends', () => {
    const o = sampleOffsets(100 * MiB, 10);
    expect(o).toHaveLength(10);
    expect(o[0]).toBeGreaterThanOrEqual(256 * 1024);
    expect(o[9]! + 64 * 1024).toBeLessThanOrEqual(100 * MiB - 256 * 1024);
    expect(sampleOffsets(1000, 10)).toEqual([]);
  });

  it('finds a zero-filled hole and nothing in an intact file', () => {
    const intact = makeFile('intact.bin', 16);
    const holed = makeFile('holed.bin', 16, 6, 11);
    const holes = (p: string) => {
      const fd = fs.openSync(p, 'r');
      try {
        return findHoles(fd, fs.statSync(p).size, 32);
      } finally {
        fs.closeSync(fd);
      }
    };
    expect(holes(intact)).toEqual([]);
    const found = holes(holed);
    expect(found.length).toBeGreaterThanOrEqual(8);
    for (const at of found) expect(at).toBeGreaterThanOrEqual(6 * MiB - MiB);
  });

  it('a single short run of zeros (padding) isn’t a hole', () => {
    const p = makeFile('padding.bin', 16);
    const buf = fs.readFileSync(p);
    buf.fill(0, 8 * MiB, 8 * MiB + 200 * 1024);
    fs.writeFileSync(p, buf);
    const fd = fs.openSync(p, 'r');
    try {
      expect(findHoles(fd, buf.length, 64)).toEqual([]);
    } finally {
      fs.closeSync(fd);
    }
  });

  it('reports holes in plain words, with where they are', async () => {
    const p = makeFile('holed2.bin', 32, 16, 24);
    const r = await checkFile('ffmpeg-not-needed', { path: p, size: 32 * MiB, durationS: 3600, videoIdx: null }, new AbortController().signal);
    expect(r?.state).toBe('holes');
    expect(r?.detail).toMatch(/blank/);
    expect(r?.detail).toMatch(/from about 3\d to 4\d min/);
  });

  it('a file that won’t open, or is empty, is unreadable', async () => {
    const sig = new AbortController().signal;
    const gone = await checkFile('x', { path: path.join(tmp, 'nope.mkv'), size: 1, durationS: 60, videoIdx: 0 }, sig);
    expect(gone).toMatchObject({ state: 'unreadable' });
    expect(gone?.detail).toMatch(/isn’t there/);
    const empty = path.join(tmp, 'empty.mkv');
    fs.writeFileSync(empty, '');
    expect(await checkFile('x', { path: empty, size: 0, durationS: 60, videoIdx: 0 }, sig)).toMatchObject({ state: 'unreadable', detail: 'The file is empty (0 bytes).' });
  });
});

describe('pictures', () => {
  it('takes one frame a minute, at most 180', () => {
    expect(frameTimes(0)).toEqual([]);
    expect(frameTimes(40)).toEqual([20]);
    expect(frameTimes(600)).toHaveLength(10);
    expect(frameTimes(600)[0]).toBe(30);
    expect(frameTimes(4 * 3600)).toHaveLength(180);
  });

  it('tells black from a dark picture', () => {
    expect(isBlack(Buffer.alloc(576, 16))).toBe(true);
    const dark = Buffer.alloc(576, 16);
    dark.fill(90, 200, 260); // a lit face in a dark room
    expect(isBlack(dark)).toBe(false);
    expect(isBlack(Buffer.alloc(576, 60))).toBe(false);
  });

  it('judges the samples', () => {
    const t = (n: number) => frameTimes(n * 60);
    const ok = Array<'ok'>(20).fill('ok');
    expect(judgeFrames(ok, t(20)).state).toBe('ok');
    expect(judgeFrames(Array(20).fill('failed'), t(20)).state).toBe('undecodable');
    expect(judgeFrames(Array(20).fill('black'), t(20)).state).toBe('black');
    // A long black stretch in the middle.
    const mid = [...ok.slice(0, 5), ...Array(BAD_RUN).fill('black'), ...ok.slice(0, 5)];
    const r = judgeFrames(mid, t(mid.length));
    expect(r.state).toBe('black');
    expect(r.detail).toMatch(/from about 6 to 15 min/);
    // Short dark scenes, and the odd frame that won't decode, are fine.
    const scattered = ok.map((s, i) => (i % 7 === 3 ? 'black' : i === 12 ? 'failed' : s));
    expect(judgeFrames(scattered, t(20)).state).toBe('ok');
    // A quarter or more that won't decode is reported.
    const broken = ok.map((s, i) => (i % 3 === 0 ? 'failed' : s));
    expect(judgeFrames(broken, t(20)).state).toBe('undecodable');
  });
});

const cfg = loadConfig();
const hasFfmpeg = spawnSync(cfg.ffmpegPath, ['-version']).status === 0;

describe.skipIf(!hasFfmpeg)('pictures, with ffmpeg', () => {
  const make = (name: string, src: string) => {
    const out = path.join(tmp, name);
    const r = spawnSync(cfg.ffmpegPath, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `${src}:s=160x90:d=200`, '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '25', out]);
    expect(r.status).toBe(0);
    return out;
  };

  it('a video that is black throughout is reported; a normal one is fine', async () => {
    const sig = new AbortController().signal;
    const black = make('black.mkv', 'color=c=black:r=5');
    const fine = make('fine.mkv', 'testsrc2=r=5');
    const size = (p: string) => fs.statSync(p).size;
    const b = await checkFile(cfg.ffmpegPath, { path: black, size: size(black), durationS: 200, videoIdx: 0 }, sig);
    expect(b).toMatchObject({ state: 'black' });
    const f = await checkFile(cfg.ffmpegPath, { path: fine, size: size(fine), durationS: 200, videoIdx: 0 }, sig);
    expect(f).toEqual({ state: 'ok', detail: null });
    // A stream index that isn't video decodes nothing.
    const none = await checkFile(cfg.ffmpegPath, { path: fine, size: size(fine), durationS: 200, videoIdx: 5 }, sig);
    expect(none).toMatchObject({ state: 'undecodable' });
  }, 60_000);

  it('stops and leaves the file unchecked when someone starts watching', async () => {
    const fine = path.join(tmp, 'fine.mkv');
    const r = await checkFile(cfg.ffmpegPath, { path: fine, size: fs.statSync(fine).size, durationS: 200, videoIdx: 0 }, new AbortController().signal, () => true);
    expect(r).toBeNull();
  });
});

describe('the queue and Needs attention', () => {
  let env: TestEnv;
  let fileId = 0;
  beforeAll(async () => {
    env = await createTestEnv();
    const db = env.ctx.db;
    const lib = db.insert(libraries).values({ name: 'Films', type: 'movies', paths: [env.dir] }).returning().get();
    const film = db.insert(items).values({ libraryId: lib.id, kind: 'movie', title: 'Broken Film', sortTitle: 'Broken Film', matchState: 'matched' }).returning().get();
    fileId = db.insert(mediaFiles).values({ libraryId: lib.id, itemId: film.id, path: `${env.dir}/broken.mkv`, size: 5_000_000, mtime: 1, probeState: 'done', duration: 5400 }).returning().get().id;
    db.insert(mediaStreams).values({ fileId, idx: 0, type: 'video', codec: 'h264' }).run();
    db.insert(mediaStreams).values({ fileId, idx: 1, type: 'video', codec: 'mjpeg', isDefault: false }).run();
  });
  afterAll(async () => {
    await env?.close();
  });
  const list = async () =>
    ((await env.app.inject({ method: 'GET', url: '/api/admin/attention', headers: { cookie: env.cookie } })).json() as { reason: string; detail: string; fileId?: number }[]).filter(
      (a) => a.reason === 'damaged_file',
    );

  it('picks up files not yet checked, or replaced since', () => {
    expect(filesToCheck(env.ctx, 10)).toEqual([expect.objectContaining({ id: fileId, videoIdx: 0, durationS: 5400 })]);
    env.ctx.db.insert(fileChecks).values({ fileId, state: 'black', detail: 'The picture is black from about 40 to 52 min.', size: 5_000_000 }).run();
    expect(filesToCheck(env.ctx, 10)).toEqual([]);
  });

  it('lists a damaged file, and Check again looks at it afresh', async () => {
    expect(await list()).toEqual([expect.objectContaining({ fileId, detail: 'The picture is black from about 40 to 52 min.' })]);
    const res = await env.app.inject({ method: 'POST', url: `/api/admin/attention/file-check/${fileId}`, headers: { cookie: env.cookie } });
    expect(res.statusCode).toBe(200);
    expect(await list()).toEqual([]);
    expect(filesToCheck(env.ctx, 10).map((f) => f.id)).toEqual([fileId]);
  });

  it('a replaced file (another size) drops off until it is checked again', async () => {
    env.ctx.db.insert(fileChecks).values({ fileId, state: 'holes', detail: 'blank', size: 1 }).run();
    expect(await list()).toEqual([]);
    expect(filesToCheck(env.ctx, 10).map((f) => f.id)).toEqual([fileId]);
  });
});
