import { describe, expect, it } from 'vitest';
import { CHROME_DESKTOP_PROFILE, IOS_SAFARI_PROFILE, NATIVE_MPV_PROFILE, type CapabilityProfile } from '../capabilities';
import type { ProbedFile, ProbedStream } from '../media';
import { qualityBitrate } from '../quality';
import { decidePlayback, NO_HW, type HwCapabilities, type PlaybackRequest } from './decide';

// ── Fixture models (mirror tools/fixtures/SPEC.md) ─────────────────────────
let nextId = 1;
function s(p: Partial<ProbedStream> & Pick<ProbedStream, 'type' | 'codec'>): ProbedStream {
  return { id: nextId++, index: 0, isDefault: false, isForced: false, isSdh: false, external: false, ...p };
}
function file(container: string, bitrate: number, streams: ProbedStream[], hasKeyframeIndex = true): ProbedFile {
  streams.filter((x) => !x.external).forEach((x, i) => (x.index = i));
  return { id: nextId++, container, durationS: 60, bitrate, streams, hasKeyframeIndex };
}
const MP4 = 'mov,mp4,m4a,3gp,3g2,mj2';
const MKV = 'matroska,webm';

const bigBuck = file(MP4, 6_000_000, [
  s({ type: 'video', codec: 'h264', profile: 'High', bitDepth: 8, width: 1920, height: 1080, fps: 24, isDefault: true }),
  s({ type: 'audio', codec: 'aac', channels: 2, language: 'eng', isDefault: true }),
  s({ type: 'subtitle', codec: 'subrip', language: 'eng', external: true, index: -1 }),
  s({ type: 'subtitle', codec: 'subrip', language: 'eng', isSdh: true, external: true, index: -1 }),
  s({ type: 'subtitle', codec: 'ass', language: 'fre', external: true, index: -1 }),
]);
const chroma = file(MKV, 18_000_000, [
  s({ type: 'video', codec: 'hevc', profile: 'Main 10', bitDepth: 10, width: 3840, height: 2160, fps: 24, hdr: 'hdr10', isDefault: true }),
  s({ type: 'audio', codec: 'truehd', channels: 8, language: 'eng', isDefault: true, title: 'TrueHD 7.1' }),
  s({ type: 'audio', codec: 'aac', channels: 2, language: 'eng', title: 'Stereo' }),
  s({ type: 'audio', codec: 'ac3', channels: 6, language: 'fre', title: 'Français' }),
  s({ type: 'subtitle', codec: 'subrip', language: 'eng' }),
  s({ type: 'subtitle', codec: 'ass', language: 'eng' }),
  s({ type: 'subtitle', codec: 'hdmv_pgs_subtitle', language: 'eng' }),
  s({ type: 'subtitle', codec: 'subrip', language: 'eng', isForced: true }),
]);
const orbit = file(MKV, 3_000_000, [
  s({ type: 'video', codec: 'av1', bitDepth: 8, width: 1920, height: 1080, fps: 24, isDefault: true }),
  s({ type: 'audio', codec: 'opus', channels: 6, language: 'eng', isDefault: true }),
  s({ type: 'subtitle', codec: 'subrip', language: 'eng', isForced: true, external: true, index: -1 }),
]);
const nightMarket = file(MKV, 4_000_000, [
  s({ type: 'video', codec: 'h264', profile: 'High', bitDepth: 8, width: 1280, height: 720, fps: 24, isDefault: true }),
  s({ type: 'audio', codec: 'eac3', channels: 6, language: 'eng', isDefault: true }),
  s({ type: 'subtitle', codec: 'subrip', language: 'eng' }),
]);
const signalLost = file(MKV, 3_000_000, [
  s({ type: 'video', codec: 'h264', profile: 'High', bitDepth: 8, width: 1280, height: 720, fps: 24, isDefault: true }),
  s({ type: 'audio', codec: 'ac3', channels: 6, language: 'eng', isDefault: true }),
]);
const harbour = file(MP4, 1_000_000, [
  s({ type: 'video', codec: 'h264', profile: 'High', bitDepth: 8, width: 640, height: 360, fps: 24, isDefault: true }),
  s({ type: 'audio', codec: 'aac', channels: 2, language: 'eng', isDefault: true }),
]);

const GPU: HwCapabilities = {
  encoders: { h264: true, hevc: true },
  decoders: { h264: true, hevc: true, av1: true, vp9: true },
  toneMap: true,
};
const orig: PlaybackRequest = { maxBitrate: null, hw: GPU };
const sub = (f: ProbedFile, codec: string) => f.streams.find((x) => x.type === 'subtitle' && x.codec === codec)!.id;
const audio = (f: ProbedFile, codec: string) => f.streams.find((x) => x.type === 'audio' && x.codec === codec)!.id;
const codes = (d: ReturnType<typeof decidePlayback>) => d.reasons.map((r) => r.code).sort();

// ── Matrix: every fixture × both built-in profiles ────────────────────────
interface Case {
  name: string;
  file: ProbedFile;
  profile: CapabilityProfile;
  req?: Partial<PlaybackRequest>;
  mode: 'direct' | 'remux' | 'transcode';
  video?: 'copy' | 'transcode';
  audio?: string; // expected output audio codec ("copy" for copy)
  reasons?: string[];
}

const P = { safari: IOS_SAFARI_PROFILE, chrome: CHROME_DESKTOP_PROFILE };
const matrix: Case[] = [
  { name: 'H.264/AAC MP4 · Safari', file: bigBuck, profile: P.safari, mode: 'direct', reasons: [] },
  { name: 'H.264/AAC MP4 · Chrome', file: bigBuck, profile: P.chrome, mode: 'direct', reasons: [] },
  {
    name: 'HEVC 10-bit HDR10 TrueHD 7.1 MKV · Safari',
    file: chroma,
    profile: P.safari,
    mode: 'remux',
    video: 'copy',
    audio: 'eac3',
    reasons: ['audio_codec', 'container'],
  },
  {
    name: 'HEVC 10-bit HDR10 TrueHD 7.1 MKV · Chrome',
    file: chroma,
    profile: P.chrome,
    mode: 'transcode',
    video: 'transcode',
    audio: 'aac',
    reasons: ['audio_channels', 'audio_codec', 'hdr_tonemap', 'video_codec'],
  },
  { name: 'AV1/Opus 5.1 MKV · Safari', file: orbit, profile: P.safari, mode: 'transcode', video: 'transcode', audio: 'eac3', reasons: ['audio_codec', 'video_codec'] },
  { name: 'AV1/Opus 5.1 MKV · Chrome', file: orbit, profile: P.chrome, mode: 'direct', reasons: [] },
  { name: 'H.264/E-AC-3 MKV · Safari', file: nightMarket, profile: P.safari, mode: 'remux', video: 'copy', audio: 'copy', reasons: ['container'] },
  { name: 'H.264/E-AC-3 MKV · Chrome', file: nightMarket, profile: P.chrome, mode: 'remux', video: 'copy', audio: 'aac', reasons: ['audio_codec', 'container'] },
  { name: 'H.264/AC-3 MKV episode · Safari', file: signalLost, profile: P.safari, mode: 'remux', video: 'copy', audio: 'copy', reasons: ['container'] },
  { name: 'H.264/AC-3 MKV episode · Chrome', file: signalLost, profile: P.chrome, mode: 'remux', video: 'copy', audio: 'aac', reasons: ['audio_codec', 'container'] },
  { name: 'Small H.264/AAC MP4 episode · Safari', file: harbour, profile: P.safari, mode: 'direct', reasons: [] },
  { name: 'Small H.264/AAC MP4 episode · Chrome', file: harbour, profile: P.chrome, mode: 'direct', reasons: [] },
  // Subtitle variants
  {
    name: 'PGS subtitle forces burn-in transcode · Safari',
    file: chroma,
    profile: P.safari,
    req: { subtitleStreamId: sub(chroma, 'hdmv_pgs_subtitle') },
    mode: 'transcode',
    video: 'transcode',
    audio: 'eac3',
    // Burn-in needs a transcode; H.264 output means the HDR source is tone mapped too.
    reasons: ['audio_codec', 'hdr_tonemap', 'subtitle_burn'],
  },
  {
    name: 'PGS subtitle forces burn-in transcode · Chrome',
    file: chroma,
    profile: P.chrome,
    req: { subtitleStreamId: sub(chroma, 'hdmv_pgs_subtitle') },
    mode: 'transcode',
    video: 'transcode',
  },
  {
    name: 'Text subtitle on iOS forces HLS (native fullscreen)',
    file: bigBuck,
    profile: P.safari,
    req: { subtitleStreamId: sub(bigBuck, 'subrip') },
    mode: 'remux',
    video: 'copy',
    audio: 'copy',
    reasons: ['subtitle_hls'],
  },
  {
    name: 'Text subtitle on Chrome stays direct (sidecar)',
    file: bigBuck,
    profile: P.chrome,
    req: { subtitleStreamId: sub(bigBuck, 'subrip') },
    mode: 'direct',
  },
  {
    name: 'Choosing the AAC stereo track on Safari copies it',
    file: chroma,
    profile: P.safari,
    req: { audioStreamId: audio(chroma, 'aac') },
    mode: 'remux',
    video: 'copy',
    audio: 'copy',
  },
  {
    name: 'Non-default audio track on an MP4 → remux (browser can’t switch tracks)',
    file: file(MP4, 4_000_000, [
      s({ type: 'video', codec: 'h264', bitDepth: 8, width: 1920, height: 1080, isDefault: true }),
      s({ type: 'audio', codec: 'aac', channels: 2, language: 'eng', isDefault: true }),
      s({ type: 'audio', codec: 'aac', channels: 2, language: 'fre' }),
    ]),
    profile: P.chrome,
    req: {},
    mode: 'direct',
  },
  // Quality limits
  {
    name: '4 Mbps cap on a 6 Mbps H.264 source transcodes to 720p',
    file: bigBuck,
    profile: P.chrome,
    req: { maxBitrate: qualityBitrate('4') },
    mode: 'transcode',
    video: 'transcode',
    reasons: ['bitrate', 'video_resolution'],
  },
];

describe('decidePlayback matrix (fixtures × client profiles)', () => {
  it.each(matrix)('$name → $mode', (c) => {
    const d = decidePlayback(c.file, c.profile, { ...orig, ...c.req });
    expect(d.mode).toBe(c.mode);
    if (c.video) expect(d.video?.action).toBe(c.video);
    if (c.audio) expect(c.audio === 'copy' ? d.audio?.action : d.audio?.codec).toBe(c.audio);
    if (c.reasons) expect(codes(d)).toEqual([...c.reasons].sort());
    // Every non-direct decision must explain itself in plain words.
    if (d.mode !== 'direct') expect(d.reasons.length).toBeGreaterThan(0);
    for (const r of d.reasons) expect(r.message.length).toBeGreaterThan(8);
  });
});

describe('reason wording', () => {
  it('names a scope 4K source "4K", not by its letterboxed height', () => {
    const scope4k = file(MKV, 6_400_000, [
      s({ type: 'video', codec: 'hevc', bitDepth: 8, width: 3840, height: 1912, isDefault: true }),
      s({ type: 'audio', codec: 'aac', channels: 6, language: 'eng', isDefault: true }),
    ]);
    const d = decidePlayback(scope4k, P.chrome, { ...orig, maxBitrate: qualityBitrate('4') });
    const msg = d.reasons.find((r) => r.code === 'video_resolution')?.message;
    expect(msg).toBe('Resolution 4K (3840×1912) is above the 720p limit for this quality');
  });
});

describe('transcode details', () => {
  it('HDR → SDR on Chrome uses NVENC + CUDA decode + tone mapping at ≤1080p', () => {
    const d = decidePlayback(chroma, CHROME_DESKTOP_PROFILE, orig);
    expect(d.video).toMatchObject({ codec: 'h264', encoder: 'h264_nvenc', hwDecode: true, toneMap: true, hdr: false });
    expect(d.video!.height).toBeLessThanOrEqual(1080);
    expect(d.video!.width).toBe(1920);
    expect(d.summary).toContain('NVENC');
  });

  it('falls back to libx264 without NVENC, and when hardware acceleration is disabled', () => {
    expect(decidePlayback(chroma, CHROME_DESKTOP_PROFILE, { maxBitrate: null, hw: NO_HW }).video?.encoder).toBe('libx264');
    const off = decidePlayback(chroma, CHROME_DESKTOP_PROFILE, { maxBitrate: null, hw: GPU, hwEnabled: false });
    expect(off.video).toMatchObject({ encoder: 'libx264', hwDecode: false });
  });

  it('no CUDA decode for tone mapping when tonemap_cuda is unavailable', () => {
    const d = decidePlayback(chroma, CHROME_DESKTOP_PROFILE, { maxBitrate: null, hw: { ...GPU, toneMap: false } });
    expect(d.video).toMatchObject({ encoder: 'h264_nvenc', hwDecode: false, toneMap: true });
  });

  it('20 Mbps on an HEVC client with a 4K source that must transcode keeps 2160p HEVC', () => {
    const hot = { ...chroma, bitrate: 60_000_000 };
    const d = decidePlayback(hot, IOS_SAFARI_PROFILE, { maxBitrate: qualityBitrate('20'), hw: GPU });
    expect(d.mode).toBe('transcode');
    expect(d.video).toMatchObject({ codec: 'hevc', encoder: 'hevc_nvenc', height: 2160 });
    expect(codes(d)).toContain('bitrate');
  });

  it('an HDR transcode for an HDR screen stays HDR (10-bit HEVC) and says so', () => {
    const hot = { ...chroma, bitrate: 60_000_000 };
    const d = decidePlayback(hot, IOS_SAFARI_PROFILE, { maxBitrate: qualityBitrate('20'), hw: GPU });
    expect(d.video).toMatchObject({ action: 'transcode', codec: 'hevc', toneMap: false, hdr: true });
    expect(d.summary).toContain('10-bit HDR');
  });

  it('with tone mapping off, HDR goes out as it is, or as plain 8-bit when it can’t stay HDR', () => {
    const off = { maxBitrate: null, hw: GPU, toneMapping: false } as const;
    // H.264 output can't carry HDR: 8-bit, colours untouched, no tone-map filter.
    const h264 = decidePlayback(chroma, CHROME_DESKTOP_PROFILE, off);
    expect(h264.video).toMatchObject({ codec: 'h264', toneMap: false, hdr: false });
    expect(codes(h264)).not.toContain('hdr_tonemap');
    // An SDR screen that decodes 10-bit HEVC gets the HDR picture copied, not converted.
    const sdrHevc = { ...IOS_SAFARI_PROFILE, hdr: false };
    const copied = decidePlayback(chroma, sdrHevc, { ...off, maxBitrate: null });
    expect(codes(copied)).not.toContain('hdr_tonemap');
    expect(copied.video?.action).toBe('copy');
    // A transcode for it stays 10-bit HDR.
    const hot = { ...chroma, bitrate: 60_000_000 };
    const kept = decidePlayback(hot, sdrHevc, { ...off, maxBitrate: qualityBitrate('20') });
    expect(kept.video).toMatchObject({ action: 'transcode', codec: 'hevc', toneMap: false, hdr: true });
    // On (the default) the same screen gets SDR.
    expect(decidePlayback(hot, sdrHevc, { maxBitrate: qualityBitrate('20'), hw: GPU }).video).toMatchObject({ toneMap: true, hdr: false });
  });

  it('tone maps an HDR transcode when the device can’t decode 10-bit HEVC, or subtitles are burned in', () => {
    const hot = { ...chroma, bitrate: 60_000_000 };
    const noTen = decidePlayback(hot, { ...IOS_SAFARI_PROFILE, hevcTenBit: false }, { maxBitrate: qualityBitrate('20'), hw: GPU });
    expect(noTen.video).toMatchObject({ toneMap: true, hdr: false });
    expect(noTen.reasons.find((r) => r.code === 'hdr_tonemap')?.message).toContain('10-bit HEVC');
    const burned = decidePlayback(hot, IOS_SAFARI_PROFILE, { maxBitrate: qualityBitrate('20'), hw: GPU, subtitleStreamId: sub(chroma, 'hdmv_pgs_subtitle') });
    expect(burned.subtitle.delivery).toBe('burn');
    expect(burned.video).toMatchObject({ toneMap: true, hdr: false });
  });

  it('keeps the total within the quality cap', () => {
    const d = decidePlayback(chroma, CHROME_DESKTOP_PROFILE, { maxBitrate: qualityBitrate('8'), hw: GPU });
    expect(d.targetBitrate).toBeLessThanOrEqual(8_000_000);
  });
});

describe('edge cases', () => {
  it('remux needs a keyframe index; otherwise transcode with a reason', () => {
    const noIdx = { ...nightMarket, hasKeyframeIndex: false };
    const d = decidePlayback(noIdx, IOS_SAFARI_PROFILE, orig);
    expect(d.mode).toBe('transcode');
    expect(codes(d)).toContain('no_keyframe_index');
  });

  it('hev1-tagged HEVC MP4 is repackaged for Safari', () => {
    const f = file(MP4, 8_000_000, [
      s({ type: 'video', codec: 'hevc', codecTag: 'hev1', bitDepth: 8, width: 1920, height: 1080, isDefault: true }),
      s({ type: 'audio', codec: 'aac', channels: 2, isDefault: true }),
    ]);
    const d = decidePlayback(f, IOS_SAFARI_PROFILE, orig);
    expect(d.mode).toBe('remux');
    expect(d.video?.tagHvc1).toBe(true);
    expect(codes(d)).toContain('video_codec_tag');
  });

  it('Dolby Vision profile 5 (no fallback layer) is tone mapped', () => {
    const f = file(MKV, 15_000_000, [
      s({ type: 'video', codec: 'hevc', bitDepth: 10, width: 3840, height: 2160, hdr: 'dv', dvProfile: 5, dvBlCompat: 0, isDefault: true }),
      s({ type: 'audio', codec: 'eac3', channels: 6, isDefault: true }),
    ]);
    const d = decidePlayback(f, IOS_SAFARI_PROFILE, orig);
    expect(d.mode).toBe('transcode');
    expect(d.video?.toneMap).toBe(true);
    expect(codes(d)).toContain('dolby_vision');
  });

  it('Dolby Vision 8.1 (HDR10 base layer) is copied on an HDR client', () => {
    const f = file(MKV, 15_000_000, [
      s({ type: 'video', codec: 'hevc', bitDepth: 10, width: 3840, height: 2160, hdr: 'dv', dvProfile: 8, dvBlCompat: 1, isDefault: true }),
      s({ type: 'audio', codec: 'eac3', channels: 6, isDefault: true }),
    ]);
    expect(decidePlayback(f, IOS_SAFARI_PROFILE, orig).mode).toBe('remux');
  });

  it('10-bit H.264 (Hi10P) always transcodes, with CPU decode', () => {
    const f = file(MKV, 4_000_000, [
      s({ type: 'video', codec: 'h264', profile: 'High 10', bitDepth: 10, width: 1920, height: 1080, isDefault: true }),
      s({ type: 'audio', codec: 'aac', channels: 2, isDefault: true }),
    ]);
    const d = decidePlayback(f, CHROME_DESKTOP_PROFILE, orig);
    expect(d.mode).toBe('transcode');
    expect(d.video?.hwDecode).toBe(false);
    expect(codes(d)).toContain('video_bit_depth');
  });

  it('is pure: same input → same output', () => {
    const a = decidePlayback(chroma, IOS_SAFARI_PROFILE, orig);
    const b = decidePlayback(chroma, IOS_SAFARI_PROFILE, orig);
    expect(a).toEqual(b);
  });
});

describe('native player profile (desktop app, mpv)', () => {
  const N = NATIVE_MPV_PROFILE;

  it('direct-plays 4K HDR10 HEVC 10-bit with TrueHD 7.1 in MKV', () => {
    const d = decidePlayback(chroma, N, orig);
    expect(d.mode).toBe('direct');
    expect(d.reasons).toEqual([]);
    expect(d.video?.hdr).toBe(true);
    expect(d.audio?.codec).toBe('truehd');
  });

  it('direct-plays a PGS subtitle instead of burning it in', () => {
    const d = decidePlayback(chroma, N, { ...orig, subtitleStreamId: sub(chroma, 'hdmv_pgs_subtitle') });
    expect(d.mode).toBe('direct');
    expect(d.subtitle).toMatchObject({ delivery: 'sidecar', codec: 'hdmv_pgs_subtitle', external: false });
  });

  it('direct-plays a non-default audio track (the player switches tracks itself)', () => {
    const d = decidePlayback(chroma, N, { ...orig, audioStreamId: audio(chroma, 'ac3') });
    expect(d.mode).toBe('direct');
    expect(d.audio?.streamId).toBe(audio(chroma, 'ac3'));
  });

  it('direct-plays codecs and containers outside the browser vocabulary', () => {
    const f = file('avi', 2_000_000, [
      s({ type: 'video', codec: 'mpeg4', bitDepth: 8, width: 720, height: 480, isDefault: true }),
      s({ type: 'audio', codec: 'mp2', channels: 2, isDefault: true }),
    ]);
    expect(decidePlayback(f, N, orig).mode).toBe('direct');
    const hi10 = file(MKV, 3_000_000, [
      s({ type: 'video', codec: 'h264', profile: 'High 10', bitDepth: 10, width: 1920, height: 1080, isDefault: true }),
      s({ type: 'audio', codec: 'dts', channels: 6, isDefault: true }),
    ]);
    expect(decidePlayback(hi10, N, orig).mode).toBe('direct');
  });

  it('a quality cap still transcodes, and then burns the image subtitle in', () => {
    const d = decidePlayback(chroma, N, { ...orig, maxBitrate: qualityBitrate('8'), subtitleStreamId: sub(chroma, 'hdmv_pgs_subtitle') });
    expect(d.mode).toBe('transcode');
    expect(d.subtitle.delivery).toBe('burn');
    expect(codes(d)).toContain('subtitle_burn');
    expect(codes(d)).toContain('bitrate');
  });

  it('browser profiles keep their behaviour (flags default off)', () => {
    expect(decidePlayback(chroma, CHROME_DESKTOP_PROFILE, { ...orig, subtitleStreamId: sub(chroma, 'hdmv_pgs_subtitle') }).subtitle.delivery).toBe('burn');
    expect(decidePlayback(chroma, CHROME_DESKTOP_PROFILE, orig).mode).not.toBe('direct');
  });
});

describe('interlaced video (D14)', () => {
  const broadcast = file(MKV, 8_000_000, [
    s({ type: 'video', codec: 'h264', profile: 'High', bitDepth: 8, width: 1920, height: 1080, fps: 25, interlaced: true, isDefault: true }),
    s({ type: 'audio', codec: 'aac', channels: 2, isDefault: true }),
  ]);
  it('a browser gets it deinterlaced, not copied', () => {
    const d = decidePlayback(broadcast, CHROME_DESKTOP_PROFILE, orig);
    expect(d.mode).toBe('transcode');
    expect(codes(d)).toContain('video_interlaced');
    expect(d.video?.deinterlace).toBe(true);
  });
  it('a native player deinterlaces itself, so it plays the file as is', () => {
    const d = decidePlayback(broadcast, NATIVE_MPV_PROFILE, orig);
    expect(codes(d)).not.toContain('video_interlaced');
    expect(d.video?.action).toBe('copy');
  });
  it('progressive and unknown files are left alone', () => {
    for (const interlaced of [false, null, undefined]) {
      const f = file(MKV, 8_000_000, [s({ ...broadcast.streams[0]!, interlaced }), broadcast.streams[1]!]);
      const d = decidePlayback(f, CHROME_DESKTOP_PROFILE, orig);
      expect(codes(d)).not.toContain('video_interlaced');
      expect(d.video?.deinterlace ?? false).toBe(false);
    }
  });
});
