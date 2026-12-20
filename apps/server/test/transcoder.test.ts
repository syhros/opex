import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CHROME_DESKTOP_PROFILE,
  IOS_SAFARI_PROFILE,
  NO_HW,
  decidePlayback,
  planFixedSegments,
  planKeyframeSegments,
  type ProbedFile,
} from '@opex/shared';
import { loadConfig } from '../src/config';
import { buildHlsCommand } from '../src/playback/ffmpeg';
import { Fmp4Parser, fragmentPts, type TrackInfo } from '../src/playback/fmp4';
import { extractKeyframes, fromFirstKeyframe } from '../src/playback/keyframes';
import { guardedInput } from '../src/playback/mediaTool';
import { Transcoder, UnreadableError, runShift } from '../src/playback/transcoder';

const cfg = loadConfig();
const hasFfmpeg = spawnSync(cfg.ffmpegPath, ['-version']).status === 0;
const log = pino({ level: 'silent' });

/** First video-fragment PTS of a segment file, given the init segment. */
function segmentStartPts(init: Buffer, seg: Buffer): { video: number | null; audio: number | null } {
  let tracks: TrackInfo[] = [];
  const out: { video: number | null; audio: number | null } = { video: null, audio: null };
  const p = new Fmp4Parser({
    onInit: (_i, t) => (tracks = t),
    onFragment: (f) => {
      const v = tracks.find((t) => t.handler === 'vide');
      const a = tracks.find((t) => t.handler === 'soun');
      if (out.video === null && v) out.video = fragmentPts(f, v);
      if (out.audio === null && a) out.audio = fragmentPts(f, a);
    },
  });
  p.push(Buffer.concat([init, seg]));
  return out;
}

describe.skipIf(!hasFfmpeg)('transcoder (real ffmpeg)', () => {
  let dir: string;
  let src: string;
  let keyframes: number[];
  const duration = 30;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opex-tc-'));
    src = path.join(dir, 'src.mkv');
    const r = spawnSync(cfg.ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', `testsrc2=s=640x360:r=24:d=${duration}`,
      '-f', 'lavfi', '-i', `sine=f=440:d=${duration}`,
      '-c:v', 'libx264', '-preset', 'veryfast', '-g', '36', '-bf', '3',
      '-c:a', 'ac3', '-ac', '6', src,
    ]);
    expect(r.status).toBe(0);
    keyframes = (await extractKeyframes(src, duration, cfg.ffprobePath)) ?? [];
  }, 60_000);

  // ffmpeg killed by tc.stop() can hold src.mkv for a moment on Windows (EBUSY): retry.
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

  const probed = (): ProbedFile => ({
    id: 1,
    container: 'matroska,webm',
    durationS: duration,
    bitrate: 1_000_000,
    hasKeyframeIndex: true,
    streams: [
      { id: 1, index: 0, type: 'video', codec: 'h264', profile: 'High', bitDepth: 8, width: 640, height: 360, fps: 24, isDefault: true, isForced: false, isSdh: false, external: false },
      { id: 2, index: 1, type: 'audio', codec: 'ac3', channels: 6, language: 'eng', isDefault: true, isForced: false, isSdh: false, external: false },
    ],
  });

  it('extracts the keyframe index from Matroska cues', () => {
    expect(keyframes.length).toBeGreaterThanOrEqual(15);
    expect(keyframes[0]).toBe(0);
    expect(keyframes[1]).toBeCloseTo(1.5, 2);
  });

  async function exercise(mode: 'remux' | 'transcode', profile = mode === 'remux' ? CHROME_DESKTOP_PROFILE : { ...CHROME_DESKTOP_PROFILE, videoCodecs: ['vp9' as const] }, codecs = ['aac', 'h264'], tag: string = mode) {
    const file = probed();
    const decision = decidePlayback(file, profile, {
      maxBitrate: null,
      hw: NO_HW,
    });
    expect(decision.mode).toBe(mode);
    const plan = mode === 'remux' ? planKeyframeSegments(keyframes, duration) : planFixedSegments(duration);
    const tc = new Transcoder({
      dir: path.join(dir, tag),
      plan,
      ffmpegPath: cfg.ffmpegPath,
      log,
      usesGpu: false,
      buildArgs: (seg, forceCpu) =>
        buildHlsCommand({
          input: src,
          startS: plan.starts[seg] ?? 0,
          segmentS: 4,
          decision,
          videoIndex: 0,
          sourceHdr: null,
          sourceFps: 24,
          forceCpu,
          preset: 'fast',
          toneMap: 'bt2390',
        }).argv(),
    });
    try {
      const last = plan.starts.length - 1;
      // Out-of-order access forces restarts (seeks), including a backwards seek.
      const order = [0, 1, last - 1, 2, last];
      const segs = new Map<number, Buffer>();
      for (const n of order) segs.set(n, fs.readFileSync(await tc.getSegment(n)));
      const init = fs.readFileSync(await tc.getInit());
      for (const [n, buf] of segs) {
        const { video, audio } = segmentStartPts(init, buf);
        // Every segment starts exactly at its planned time, whichever ffmpeg run produced it.
        expect(video, `segment ${n} video`).not.toBeNull();
        expect(video!).toBeCloseTo(plan.starts[n]!, 1);
        expect(Math.abs(audio! - plan.starts[n]!)).toBeLessThan(0.1);
      }
      // The whole stream (init + all segments in order) is a valid, gap-free MP4.
      for (let n = 0; n <= last; n++) if (!segs.has(n)) segs.set(n, fs.readFileSync(await tc.getSegment(n)));
      // The cache size it reports (kept as it writes) matches what is on disk.
      const onDisk = fs
        .readdirSync(path.join(dir, tag))
        .filter((f) => f === 'init.mp4' || f.endsWith('.m4s'))
        .reduce((sum, f) => sum + fs.statSync(path.join(dir, tag, f)).size, 0);
      expect(tc.dirSize()).toBe(onDisk);
      const joined = path.join(dir, `${tag}-joined.mp4`);
      fs.writeFileSync(joined, Buffer.concat([init, ...[...segs.keys()].sort((a, b) => a - b).map((n) => segs.get(n)!)]));
      const pr = spawnSync(cfg.ffprobePath, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_name', '-of', 'json', joined]);
      const info = JSON.parse(pr.stdout.toString()) as { format: { duration: string }; streams: { codec_name: string }[] };
      expect(Number(info.format.duration)).toBeGreaterThan(duration - 1);
      expect(info.streams.map((s) => s.codec_name).sort()).toEqual(codecs);
      return plan;
    } finally {
      tc.stop();
    }
  }

  it('remux: copies video into exact keyframe-aligned segments with absolute timestamps', async () => {
    const plan = await exercise('remux');
    expect(plan.starts.every((s) => keyframes.includes(s) || s === 0)).toBe(true);
  }, 120_000);

  it('transcode: fixed 4s segments with forced keyframes, seekable out of order', async () => {
    const plan = await exercise('transcode');
    expect(plan.starts.slice(0, 3)).toEqual([0, 4, 8]);
  }, 180_000);

  it('remux for Safari: copies AC-3 audio into fMP4 (needs delay_moov)', async () => {
    // Regression: with empty_moov alone ffmpeg refuses to write the header for AC-3/E-AC-3.
    await exercise('remux', IOS_SAFARI_PROFILE, ['ac3', 'h264'], 'remux-ac3');
  }, 120_000);

  it('builds a Safari remux command that copies HEVC with an hvc1 tag', () => {
    const f = probed();
    f.streams[0] = { ...f.streams[0]!, codec: 'hevc', bitDepth: 10 };
    const d = decidePlayback(f, IOS_SAFARI_PROFILE, { maxBitrate: null, hw: NO_HW });
    const argv = buildHlsCommand({ input: src, startS: 8, segmentS: 4, decision: d, videoIndex: 0, sourceHdr: null, sourceFps: 24, preset: 'balanced', toneMap: 'bt2390' }).argv();
    expect(argv).toEqual(expect.arrayContaining(['-c:v', 'copy', '-tag:v', 'hvc1', '-c:a', 'copy']));
    expect(argv[argv.indexOf('-ss') + 1]).toBe('8.180');
    expect(argv.join(' ')).toContain('frag_keyframe+empty_moov+delay_moov+default_base_moof+negative_cts_offsets');
  });
});

describe('deinterlacing (command only)', () => {
  const ilace = (): ProbedFile => ({
    id: 1,
    container: 'matroska,webm',
    durationS: 60,
    bitrate: 8_000_000,
    hasKeyframeIndex: true,
    streams: [
      { id: 1, index: 0, type: 'video', codec: 'h264', bitDepth: 8, width: 1920, height: 1080, fps: 25, interlaced: true, isDefault: true, isForced: false, isSdh: false, external: false },
      { id: 2, index: 1, type: 'audio', codec: 'ac3', channels: 2, isDefault: true, isForced: false, isSdh: false, external: false },
    ],
  });
  const GPU = { encoders: { h264: true, hevc: true }, decoders: { h264: true, hevc: true, av1: true, vp9: true }, toneMap: true };
  const vf = (argv: string[]) => argv[argv.indexOf('-vf') + 1] ?? '';
  it('runs bwdif first, one frame per frame, only on frames marked interlaced', () => {
    const d = decidePlayback(ilace(), CHROME_DESKTOP_PROFILE, { maxBitrate: null, hw: NO_HW });
    const argv = buildHlsCommand({ input: 'x.mkv', startS: 0, segmentS: 4, decision: d, videoIndex: 0, sourceHdr: null, sourceFps: 25, preset: 'balanced', toneMap: 'bt2390' }).argv();
    expect(vf(argv)).toMatch(/^bwdif=mode=send_frame:parity=auto:deint=interlaced,scale=/);
  });
  it('uses the CUDA deinterlacer when the GPU decodes', () => {
    const d = decidePlayback(ilace(), CHROME_DESKTOP_PROFILE, { maxBitrate: null, hw: GPU });
    const argv = buildHlsCommand({ input: 'x.mkv', startS: 0, segmentS: 4, decision: d, videoIndex: 0, sourceHdr: null, sourceFps: 25, preset: 'balanced', toneMap: 'bt2390' }).argv();
    expect(d.video?.hwDecode).toBe(true);
    expect(vf(argv)).toMatch(/^bwdif_cuda=mode=send_frame:parity=auto:deint=interlaced,scale_cuda=/);
  });
});

describe('HDR transcodes (command only)', () => {
  const hdrFile = (): ProbedFile => ({
    id: 1,
    container: 'matroska,webm',
    durationS: 60,
    bitrate: 60_000_000,
    hasKeyframeIndex: true,
    streams: [
      { id: 1, index: 0, type: 'video', codec: 'hevc', profile: 'Main 10', bitDepth: 10, width: 3840, height: 1608, fps: 24, hdr: 'hdr10', isDefault: true, isForced: false, isSdh: false, external: false },
      { id: 2, index: 1, type: 'audio', codec: 'eac3', channels: 6, isDefault: true, isForced: false, isSdh: false, external: false },
    ],
  });
  const GPU = { encoders: { h264: true, hevc: true }, decoders: { h264: true, hevc: true, av1: true, vp9: true }, toneMap: true };
  const build = (d: ReturnType<typeof decidePlayback>, forceCpu = false) =>
    buildHlsCommand({ input: 'x.mkv', startS: 0, segmentS: 4, decision: d, videoIndex: 0, sourceHdr: 'hdr10', sourceFps: 24, preset: 'balanced', toneMap: 'bt2390', forceCpu }).argv().join(' ');

  it('uses the chosen tone-mapping algorithm, and none with tone mapping off', () => {
    const d = decidePlayback(hdrFile(), CHROME_DESKTOP_PROFILE, { maxBitrate: 20_000_000, hw: GPU });
    const with_ = (algo: 'clip' | 'gamma' | 'linear', forceCpu = false) =>
      buildHlsCommand({ input: 'x.mkv', startS: 0, segmentS: 4, decision: d, videoIndex: 0, sourceHdr: 'hdr10', sourceFps: 24, preset: 'balanced', toneMap: algo, forceCpu }).argv().join(' ');
    expect(with_('clip')).toContain('tonemap_cuda=format=nv12:p=bt709:t=bt709:m=bt709:tonemap=clip');
    expect(with_('linear', true)).toContain('tonemapx=tonemap=linear');
    const off = decidePlayback(hdrFile(), CHROME_DESKTOP_PROFILE, { maxBitrate: 20_000_000, hw: GPU, toneMapping: false });
    expect(off.video).toMatchObject({ action: 'transcode', codec: 'h264', hdr: false, toneMap: false });
    const cpu = build(off, true);
    expect(cpu).not.toContain('tonemap');
    expect(cpu).toContain('format=yuv420p');
    expect(cpu).not.toContain('yuv420p10le');
  });

  it('keeps HDR as 10-bit Main 10 HEVC with BT.2020 / PQ tags (NVENC and CPU)', () => {
    const d = decidePlayback(hdrFile(), IOS_SAFARI_PROFILE, { maxBitrate: 20_000_000, hw: GPU });
    expect(d.video).toMatchObject({ action: 'transcode', hdr: true, toneMap: false });
    const gpu = build(d);
    expect(gpu).toContain('scale_cuda=w=3840:h=1608:format=p010');
    expect(gpu).toContain('-profile:v main10');
    expect(gpu).toContain('-color_primaries bt2020 -color_trc smpte2084 -colorspace bt2020nc');
    expect(gpu).not.toContain('tonemap');
    const cpu = build(d, true);
    expect(cpu).toContain('format=yuv420p10le');
    expect(cpu).toContain('-pix_fmt yuv420p10le');
    expect(cpu).toContain('-color_trc smpte2084');
  });

  it('a tone-mapped transcode stays 8-bit and is tagged SDR (BT.709)', () => {
    const d = decidePlayback(hdrFile(), { ...IOS_SAFARI_PROFILE, hdr: false }, { maxBitrate: 20_000_000, hw: GPU });
    expect(d.video).toMatchObject({ hdr: false, toneMap: true });
    const gpu = build(d);
    expect(gpu).toContain('tonemap_cuda');
    expect(gpu).toContain('-color_primaries bt709 -color_trc bt709 -colorspace bt709');
    expect(gpu).not.toContain('main10');
    expect(gpu).not.toContain('smpte2084 -colorspace');
  });
});

describe('a stopped transcoder', () => {
  it('starts no ffmpeg for a late init request', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opex-tc-stopped-'));
    let builds = 0;
    const tc = new Transcoder({
      dir,
      plan: planFixedSegments(20),
      ffmpegPath: 'ffmpeg-that-does-not-exist',
      log: pino({ level: 'silent' }),
      usesGpu: false,
      segmentTimeoutMs: 300,
      buildArgs: () => {
        builds++;
        return [];
      },
    });
    tc.stop();
    await expect(tc.getInit()).rejects.toThrow('session stopped');
    await expect(tc.getSegment(0)).rejects.toThrow('session stopped');
    expect(builds).toBe(0);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe.skipIf(!hasFfmpeg)('copying the video from a point in the middle', () => {
  it('shows what is at that point, not the keyframe ffmpeg started reading from', async () => {
    // With B-frames, ffmpeg seeks a moment before what -ss asks, so a seek to the planned keyframe
    // itself began at the keyframe before it. The picture gets brighter with time (8 levels a second), so a segment's first
    // frame says which moment it really is.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opex-tc-preroll-'));
    const src = path.join(dir, 'ramp.mkv');
    const made = spawnSync(cfg.ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', "nullsrc=s=64x64:r=25:d=30,geq=lum='8*T':cb=128:cr=128",
      '-f', 'lavfi', '-i', 'sine=f=440:d=30',
      '-c:v', 'libx264', '-preset', 'veryfast', '-g', '50', '-keyint_min', '50', '-sc_threshold', '0', '-bf', '2',
      '-c:a', 'ac3', src,
    ]);
    expect(made.status).toBe(0);
    const keyframes = (await extractKeyframes(src, 30, cfg.ffprobePath)) ?? [];
    const plan = planKeyframeSegments(keyframes, 30);
    const file: ProbedFile = {
      id: 1,
      container: 'matroska,webm',
      durationS: 30,
      bitrate: 500_000,
      hasKeyframeIndex: true,
      streams: [
        { id: 1, index: 0, type: 'video', codec: 'h264', profile: 'High', bitDepth: 8, width: 64, height: 64, fps: 25, isDefault: true, isForced: false, isSdh: false, external: false },
        { id: 2, index: 1, type: 'audio', codec: 'ac3', channels: 2, language: 'eng', isDefault: true, isForced: false, isSdh: false, external: false },
      ],
    };
    const decision = decidePlayback(file, CHROME_DESKTOP_PROFILE, { maxBitrate: null, hw: NO_HW });
    expect(decision.mode).toBe('remux');
    const tc = new Transcoder({
      dir: path.join(dir, 'out'),
      plan,
      ffmpegPath: cfg.ffmpegPath,
      log,
      usesGpu: false,
      buildArgs: (seg, forceCpu) =>
        buildHlsCommand({ input: src, startS: plan.starts[seg] ?? 0, segmentS: 4, decision, videoIndex: 0, sourceHdr: null, sourceFps: 25, forceCpu, preset: 'fast', toneMap: 'bt2390' }).argv(),
    });
    try {
      const mid = plan.starts.findIndex((t) => t >= 12);
      expect(mid).toBeGreaterThan(0);
      // The middle first, so this run starts there (asking for the init first would start at 0).
      const first = fs.readFileSync(await tc.getSegment(mid));
      const init = fs.readFileSync(await tc.getInit());
      for (const n of [mid, mid + 1]) {
        // Asked for in order from the middle: the next segment comes from the same run, and comes at all.
        // Decoded as a browser's MSE does, without the init's edit list (which would hide a pre-roll).
        const seg = n === mid ? first : fs.readFileSync(await tc.getSegment(n));
        const joined = path.join(dir, `seg${n}.mp4`);
        fs.writeFileSync(joined, Buffer.concat([init, seg]));
        expect(segmentStartPts(init, seg).video!).toBeCloseTo(plan.starts[n]!, 1);
        const frame = spawnSync(cfg.ffmpegPath, ['-v', 'error', '-ignore_editlist', '1', '-i', joined, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-']);
        const luma = frame.stdout.reduce((a, b) => a + b, 0) / frame.stdout.length;
        expect(luma / 8, `segment ${n} shows second`).toBeCloseTo(plan.starts[n]!, 0);
      }
    } finally {
      tc.stop();
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  }, 60_000);
});

describe.skipIf(!hasFfmpeg)('a part of the file ffmpeg finds nothing in', () => {
  it('fails that segment as unreadable, once, without starting ffmpeg again', async () => {
    // A download with a zero-filled hole: ffmpeg exits cleanly having written nothing.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opex-tc-hole-'));
    const src = path.join(dir, 'short.mkv');
    const made = spawnSync(cfg.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=24:d=1', '-c:v', 'libx264', src]);
    expect(made.status).toBe(0);
    let builds = 0;
    const tc = new Transcoder({
      dir,
      plan: planFixedSegments(40),
      ffmpegPath: cfg.ffmpegPath,
      log,
      usesGpu: false,
      buildArgs: () => {
        builds++;
        // Seek past the end of a 1 s file: nothing to encode, exit 0.
        return ['-hide_banner', '-loglevel', 'error', '-ss', '30', ...guardedInput(src), '-f', 'null', '-'];
      },
    });
    try {
      await expect(tc.getSegment(5)).rejects.toBeInstanceOf(UnreadableError);
      await expect(tc.getSegment(5)).rejects.toBeInstanceOf(UnreadableError);
      expect(builds).toBe(1);
    } finally {
      tc.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('keyframe times from ffprobe', () => {
  it('shifts to the first keyframe, even for very long lists', () => {
    expect(fromFirstKeyframe([2.5, 4.5, 2.0, 10])).toEqual([0.5, 2.5, 0, 8]);
    // A negative first time is clamped, not used as the base (as before).
    expect(fromFirstKeyframe([-0.1, 1.9])).toEqual([0, 1.9]);
    // Math.min(...list) throws RangeError on lists this long.
    const long = Array.from({ length: 300_000 }, (_, i) => 1 + i * 0.5);
    const out = fromFirstKeyframe(long);
    expect(out[0]).toBe(0);
    expect(out[299_999]).toBeCloseTo(149_999.5);
  });

  it('gives up straight away when the job is already cancelled', async () => {
    const ac = new AbortController();
    ac.abort();
    const tiny = path.join(os.tmpdir(), `opex-kf-${process.pid}.ts`);
    fs.writeFileSync(tiny, Buffer.alloc(188 * 4, 0x47));
    try {
      expect(await extractKeyframes(tiny, 10, 'opex-no-such-ffprobe', ac.signal)).toBeNull();
    } finally {
      fs.rmSync(tiny, { force: true });
    }
  });
});

describe('runShift', () => {
  const tracks = [
    { id: 1, handler: 'vide', timescale: 90000, defaultSampleDuration: 0 },
    { id: 2, handler: 'soun', timescale: 48000, defaultSampleDuration: 0 },
  ];
  const traf = (trackId: number, baseDecodeTime: number, firstCto = 0) => ({ trackId, baseDecodeTime, firstCto, duration: 0, sampleCount: 1, tfdtOffset: -1, tfdtVersion: 1 });
  const frag = (...trafs: ReturnType<typeof traf>[]) => ({ data: Buffer.alloc(0), trafs, moofOffset: 0, mfhdSeqOffset: -1 });

  it('moves every track by the same time, keeping the audio offset from the picture', () => {
    // Video's first frame at 0.5 s (dts 0.4 + cto 0.1), audio from 0.54 s; planned start 120 s.
    const shift = runShift(frag(traf(1, 36000, 9000), traf(2, 25920)), tracks, 120)!;
    expect(0.5 + shift).toBeCloseTo(120, 6);
    expect(0.54 + shift).toBeCloseTo(120.04, 6);
  });

  it('keeps every track at or above zero at the start of the file', () => {
    // Audio starts 20 ms before the first frame at the very start.
    const shift = runShift(frag(traf(1, 1800), traf(2, 0)), tracks, 0)!;
    expect(shift).toBe(0);
  });
});
