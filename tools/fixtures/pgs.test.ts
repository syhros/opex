import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findFfmpeg, findFfprobe, isAvailable, run } from './ffmpeg';
import {
  decodeRle,
  encodeRle,
  parseSup,
  periodicCues,
  renderText,
  SEG_END,
  SEG_ODS,
  SEG_PCS,
  SEG_PDS,
  SEG_WDS,
  writeSup,
} from './pgs';

function u16(b: Buffer, o: number) {
  return b.readUInt16BE(o);
}

describe('renderText', () => {
  it('renders a 1-bit bitmap with padding and ink', () => {
    const bmp = renderText('PGS 3', 8);
    expect(bmp.width).toBe(5 * 48 - 8 + 16);
    expect(bmp.height).toBe(7 * 8 + 16);
    expect(new Set(bmp.pixels)).toEqual(new Set([0, 1]));
    // padding rows are transparent
    expect(bmp.pixels.subarray(0, bmp.width * 8).every((p) => p === 0)).toBe(true);
  });
});

describe('RLE', () => {
  it('round-trips rendered text', () => {
    const bmp = renderText('PGS 12', 8);
    const rle = encodeRle(bmp);
    expect(decodeRle(rle, bmp.width, bmp.height).pixels).toEqual(bmp.pixels);
    expect(rle.length).toBeLessThan(bmp.pixels.length / 4);
  });

  it('round-trips every run-length form, including long runs and many colours', () => {
    const width = 20_000; // > 16383 forces a run split
    const height = 3;
    const pixels = new Uint8Array(width * height);
    // row 0: all transparent; row 1: all colour 7; row 2: a mix of short and long runs
    pixels.fill(7, width, 2 * width);
    const row2 = pixels.subarray(2 * width);
    let x = 0;
    for (const [colour, len] of [
      [3, 1],
      [0, 1],
      [3, 2],
      [0, 63],
      [5, 3],
      [5, 0],
      [9, 63],
      [0, 64],
      [1, 64],
      [2, 300],
      [0, 5000],
    ] as const) {
      row2.fill(colour, x, x + len);
      x += len;
    }
    row2.fill(4, x);
    const bmp = { width, height, pixels };
    expect(decodeRle(encodeRle(bmp), width, height).pixels).toEqual(pixels);
  });

  it('encodes the spec byte patterns', () => {
    const enc = (row: number[]) => [
      ...encodeRle({ width: row.length, height: 1, pixels: Uint8Array.from(row) }),
    ];
    expect(enc([1])).toEqual([1, 0, 0]);
    expect(enc([0])).toEqual([0, 1, 0, 0]);
    expect(enc([2, 2])).toEqual([2, 2, 0, 0]);
    expect(enc([2, 2, 2])).toEqual([0, 0x83, 2, 0, 0]);
    expect(enc(Array(100).fill(0))).toEqual([0, 0x40, 100, 0, 0]);
    expect(enc(Array(100).fill(6))).toEqual([0, 0xc0, 100, 6, 0, 0]);
  });

  it('rejects malformed data', () => {
    expect(() => decodeRle(Buffer.from([1, 1, 0, 0]), 1, 1)).toThrow();
    expect(() => decodeRle(Buffer.from([1]), 1, 1)).toThrow();
  });
});

describe('writeSup', () => {
  const cues = periodicCues(20);
  const sup = writeSup(cues);
  const segs = parseSup(sup);

  it('produces cues every 5 s shown for 4 s', () => {
    expect(cues.map((c) => [c.start, c.end, c.text])).toEqual([
      [0.5, 4.5, 'PGS 1'],
      [5.5, 9.5, 'PGS 2'],
      [10.5, 14.5, 'PGS 3'],
      [15.5, 19.5, 'PGS 4'],
    ]);
  });

  it('writes PCS/WDS/PDS/ODS/END display sets followed by clear sets', () => {
    const types = segs.map((s) => s.type);
    const show = [SEG_PCS, SEG_WDS, SEG_PDS, SEG_ODS, SEG_END];
    const clear = [SEG_PCS, SEG_WDS, SEG_END];
    expect(types).toEqual(Array.from({ length: 4 }, () => [...show, ...clear]).flat());
    expect(sup.subarray(0, 2).toString('latin1')).toBe('PG');
  });

  it('uses 90 kHz PTS and increasing composition numbers', () => {
    const pcs = segs.filter((s) => s.type === SEG_PCS);
    expect(pcs.map((s) => s.pts)).toEqual([
      45_000, 405_000, 495_000, 855_000, 945_000, 1_305_000, 1_395_000, 1_755_000,
    ]);
    expect(pcs.map((s) => u16(s.payload, 5))).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    for (const s of segs) expect(s.dts).toBe(0);
  });

  it('places the object bottom-centre on a 1920x1080 canvas', () => {
    const [pcs, wds, , ods] = segs;
    expect(u16(pcs!.payload, 0)).toBe(1920);
    expect(u16(pcs!.payload, 2)).toBe(1080);
    expect(pcs!.payload[7]).toBe(0x80); // epoch start
    expect(pcs!.payload[10]).toBe(1); // one object
    const w = u16(ods!.payload, 7);
    const h = u16(ods!.payload, 9);
    const x = u16(pcs!.payload, 15);
    const y = u16(pcs!.payload, 17);
    expect(x).toBe(Math.floor((1920 - w) / 2));
    expect(y + h).toBe(1080 - 80);
    expect([
      u16(wds!.payload, 2),
      u16(wds!.payload, 4),
      u16(wds!.payload, 6),
      u16(wds!.payload, 8),
    ]).toEqual([x, y, w, h]);
    const clearPcs = segs[5]!;
    expect(clearPcs.payload[10]).toBe(0); // no objects
  });

  it('stores the RLE bitmap in the ODS', () => {
    const ods = segs[3]!.payload;
    expect(ods[3]).toBe(0xc0); // first and last fragment
    const dataLen = ods.readUIntBE(4, 3);
    const w = u16(ods, 7);
    const h = u16(ods, 9);
    expect(dataLen).toBe(ods.length - 7);
    expect(decodeRle(ods.subarray(11), w, h).pixels).toEqual(renderText('PGS 1').pixels);
  });

  it('fragments objects larger than one segment', () => {
    // 60 'W's on a wide canvas: ~15 RLE bytes per glyph row, ~160 KiB in total.
    const text = 'W'.repeat(60);
    const big = writeSup([{ start: 1, end: 2, text }], { scale: 20, width: 8000 });
    const ods = parseSup(big).filter((s) => s.type === SEG_ODS);
    expect(ods.length).toBeGreaterThan(1);
    expect(ods[0]!.payload[3]).toBe(0x80);
    expect(ods.at(-1)!.payload[3]).toBe(0x40);
    const first = ods[0]!.payload;
    const rle = Buffer.concat([
      first.subarray(11),
      ...ods.slice(1).map((s) => s.payload.subarray(4)),
    ]);
    expect(rle.length + 4).toBe(first.readUIntBE(4, 3));
    const bmp = renderText(text, 20);
    const decoded = decodeRle(rle, u16(first, 7), u16(first, 9)).pixels;
    expect(Buffer.from(decoded).equals(Buffer.from(bmp.pixels))).toBe(true);
  });

  it('rejects bad cues', () => {
    expect(() => writeSup([{ start: 2, end: 1, text: 'x' }])).toThrow();
    expect(() => parseSup(Buffer.from('XX'))).toThrow();
  });
});

const ffmpeg = findFfmpeg();
const ffprobe = findFfprobe(ffmpeg);
const haveFfmpeg = (await isAvailable(ffmpeg)) && (await isAvailable(ffprobe));

describe.skipIf(!haveFfmpeg)('ffmpeg integration', () => {
  let dir = '';
  let supPath = '';
  const cues = periodicCues(30); // 6 cues

  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'opex-pgs-'));
    supPath = path.join(dir, 'x.sup');
    writeFileSync(supPath, writeSup(cues));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('ffprobe identifies the stream as hdmv_pgs_subtitle 1920x1080', async () => {
    const r = await run(ffprobe, ['-v', 'error', '-show_streams', '-of', 'json', supPath]);
    expect(r.code).toBe(0);
    const streams = (JSON.parse(r.stdout.toString()) as { streams: Record<string, unknown>[] })
      .streams;
    expect(streams).toHaveLength(1);
    expect(streams[0]).toMatchObject({
      codec_name: 'hdmv_pgs_subtitle',
      width: 1920,
      height: 1080,
    });
  });

  it('decodes one bitmap event and one clear per cue', async () => {
    const r = await run(ffprobe, ['-v', 'error', '-show_frames', '-of', 'json', supPath]);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    const frames = (
      JSON.parse(r.stdout.toString()) as { frames: { num_rects: number; pts_time: string }[] }
    ).frames;
    expect(frames.filter((f) => f.num_rects === 1).map((f) => Number(f.pts_time))).toEqual(
      cues.map((c) => c.start),
    );
    expect(frames.filter((f) => f.num_rects === 0).map((f) => Number(f.pts_time))).toEqual(
      cues.map((c) => c.end),
    );
  });

  it('ffmpeg -f null decodes the expected number of subtitle events', async () => {
    // Bitmap subs need a bitmap encoder to flow through ffmpeg; dvdsub re-encodes each shown event.
    const r = await run(ffmpeg, [
      '-v',
      'error',
      '-i',
      supPath,
      '-map',
      '0:s',
      '-c:s',
      'dvdsub',
      '-f',
      'framecrc',
      '-',
    ]);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    const events = r.stdout
      .toString()
      .split(/\r?\n/)
      .filter((l) => /^\s*0,/.test(l));
    expect(events).toHaveLength(cues.length);
    const nul = await run(ffmpeg, [
      '-v',
      'error',
      '-i',
      supPath,
      '-map',
      '0:s',
      '-c:s',
      'dvdsub',
      '-f',
      'null',
      '-',
    ]);
    expect(nul.code).toBe(0);
    expect(nul.stderr).toBe('');
  });

  it('overlays onto video: text visible during a cue, gone after the clear', async () => {
    // -copyts keeps the .sup timestamps; without it ffmpeg shifts each input to start at 0.
    const fps = 10;
    const r = await run(ffmpeg, [
      '-v',
      'error',
      '-copyts',
      '-f',
      'lavfi',
      '-i',
      `color=black:s=1920x1080:r=${fps}:d=8`,
      '-i',
      supPath,
      '-filter_complex',
      '[0:v][1:s]overlay,scale=192:108,format=gray',
      '-f',
      'rawvideo',
      '-',
    ]);
    expect(r.code).toBe(0);
    const frameSize = 192 * 108;
    expect(r.stdout.length).toBeGreaterThanOrEqual(8 * fps * frameSize);
    const ink = (t: number) => {
      const i = Math.round(t * fps);
      const f = r.stdout.subarray(i * frameSize, (i + 1) * frameSize);
      let lit = 0;
      let lowest = 0;
      f.forEach((v, px) => {
        if (v > 128) {
          lit++;
          lowest = Math.max(lowest, Math.floor(px / 192));
        }
      });
      return { lit, lowest };
    };
    expect(ink(0.2).lit).toBe(0); // before cue 1 (0.5-4.5)
    const during = ink(2);
    expect(during.lit).toBeGreaterThan(10);
    expect(during.lowest).toBeGreaterThan(80); // bottom of the frame
    expect(ink(5).lit).toBe(0); // after the clear at 4.5, before cue 2 at 5.5
    expect(ink(7).lit).toBeGreaterThan(10); // cue 2
  });
});
