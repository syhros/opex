import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findFfmpeg, findFfprobe, isAvailable, run } from './ffmpeg';
import { encodeTrueHd71, sineChannels } from './truehd';

/** Sines plus deterministic noise, so the residual coding is exercised properly. */
function testSignal(seconds: number): Int16Array[] {
  const chans = sineChannels([220, 247, 262, 60, 294, 330, 349, 392], seconds, 0.3);
  let seed = 12345;
  for (const ch of chans) {
    for (let i = 0; i < ch.length; i++) {
      seed = (seed * 1103515245 + 12345) >>> 0;
      ch[i] = ch[i]! + ((seed >>> 16) % 64) - 32;
    }
  }
  return chans;
}

/** Expected interleaved s32le output for the given channel order. */
function interleave(chans: Int16Array[], order: number[]): Buffer {
  const n = chans[0]!.length;
  const out = Buffer.alloc(n * order.length * 4);
  let o = 0;
  for (let i = 0; i < n; i++) {
    for (const c of order) {
      out.writeInt32LE(chans[c]![i]! * 65536, o);
      o += 4;
    }
  }
  return out;
}

describe('encodeTrueHd71', () => {
  it('starts every access unit with a major sync at the configured interval', () => {
    const buf = encodeTrueHd71(sineChannels([1, 2, 3, 4, 5, 6, 7, 8], 0.1), {
      majorSyncInterval: 8,
    });
    let off = 0;
    let au = 0;
    while (off < buf.length) {
      const len = (buf.readUInt16BE(off) & 0xfff) * 2;
      const major = buf.readUInt32BE(off + 4) === 0xf8726fba;
      expect(major).toBe(au % 8 === 0);
      off += len;
      au++;
    }
    expect(off).toBe(buf.length);
    expect(au).toBe(4800 / 40);
  });

  it('validates its input', () => {
    expect(() => encodeTrueHd71(sineChannels([1, 2], 0.1))).toThrow(/8 channels/);
    expect(() => encodeTrueHd71(sineChannels([1, 2, 3, 4, 5, 6, 7, 8], 0.0101))).toThrow(
      /multiple/,
    );
  });
});

const ffmpeg = findFfmpeg();
const ffprobe = findFfprobe(ffmpeg);
const haveFfmpeg = (await isAvailable(ffmpeg)) && (await isAvailable(ffprobe));

describe.skipIf(!haveFfmpeg)('TrueHD through ffmpeg', () => {
  let dir = '';
  let thd = '';
  const chans = testSignal(0.5);

  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'opex-thd-'));
    thd = path.join(dir, 'a.thd');
    writeFileSync(thd, encodeTrueHd71(chans));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('ffprobe reports TrueHD 7.1, 8 channels, 48 kHz', async () => {
    const r = await run(ffprobe, ['-v', 'error', '-show_streams', '-of', 'json', thd]);
    expect(r.code).toBe(0);
    const [s] = (JSON.parse(r.stdout.toString()) as { streams: Record<string, unknown>[] }).streams;
    expect(s).toMatchObject({
      codec_name: 'truehd',
      channels: 8,
      channel_layout: '7.1',
      sample_rate: '48000',
    });
  });

  it('decodes the 7.1 presentation bit-exactly with no errors', async () => {
    const r = await run(ffmpeg, ['-v', 'error', '-f', 'truehd', '-i', thd, '-f', 's32le', '-']);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    expect(r.stdout.equals(interleave(chans, [0, 1, 2, 3, 4, 5, 6, 7]))).toBe(true);
  });

  it('decodes the 5.1 and stereo presentations bit-exactly', async () => {
    const six = await run(ffmpeg, [
      '-v',
      'error',
      '-downmix',
      '5.1(side)',
      '-f',
      'truehd',
      '-i',
      thd,
      '-f',
      's32le',
      '-',
    ]);
    expect(six.stderr).toBe('');
    // 5.1(side) native order: FL FR FC LFE SL SR
    expect(six.stdout.equals(interleave(chans, [0, 1, 2, 3, 6, 7]))).toBe(true);
    const two = await run(ffmpeg, [
      '-v',
      'error',
      '-downmix',
      'stereo',
      '-f',
      'truehd',
      '-i',
      thd,
      '-f',
      's32le',
      '-',
    ]);
    expect(two.stderr).toBe('');
    expect(two.stdout.equals(interleave(chans, [0, 1]))).toBe(true);
  });

  it('decodes correctly when starting mid-stream (after a seek)', async () => {
    const r = await run(ffmpeg, [
      '-v',
      'error',
      '-ss',
      '0.25',
      '-f',
      'truehd',
      '-i',
      thd,
      '-f',
      's32le',
      '-',
    ]);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    const full = interleave(chans, [0, 1, 2, 3, 4, 5, 6, 7]);
    expect(r.stdout.length).toBeGreaterThan(0);
    // The decoded tail must be an exact suffix of the full decode.
    expect(full.subarray(full.length - r.stdout.length).equals(r.stdout)).toBe(true);
  });

  it('muxes into Matroska and transcodes to AAC', async () => {
    const mkv = path.join(dir, 'a.mkv');
    const mux = await run(ffmpeg, [
      '-v',
      'error',
      '-y',
      '-f',
      'truehd',
      '-i',
      thd,
      '-c',
      'copy',
      mkv,
    ]);
    expect(mux.code).toBe(0);
    const aac = await run(ffmpeg, [
      '-v',
      'error',
      '-i',
      mkv,
      '-c:a',
      'aac',
      '-ac',
      '2',
      '-f',
      'adts',
      '-',
    ]);
    expect(aac.code).toBe(0);
    expect(aac.stderr).toBe('');
    expect(aac.stdout.length).toBeGreaterThan(1000);
  });
});
