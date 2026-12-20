import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { matchSidecar } from '../src/library/parser';
import { detectHdr, mapProbe, probeFile, sidecarStreams, type FfprobeJson } from '../src/library/probe';

// Recorded (trimmed) ffprobe output for an HDR10 HEVC MKV with TrueHD + PGS + forced SRT.
const HDR10_MKV: FfprobeJson = {
  streams: [
    {
      index: 0,
      codec_name: 'hevc',
      codec_type: 'video',
      codec_tag_string: '[0][0][0][0]',
      profile: 'Main 10',
      level: 153,
      width: 3840,
      height: 2160,
      pix_fmt: 'yuv420p10le',
      color_space: 'bt2020nc',
      color_transfer: 'smpte2084',
      color_primaries: 'bt2020',
      avg_frame_rate: '24/1',
      r_frame_rate: '24/1',
      disposition: { default: 1, forced: 0, hearing_impaired: 0, attached_pic: 0 },
      tags: { BPS: '25000000', DURATION: '00:01:00.000000000' },
      side_data_list: [{ side_data_type: 'Mastering display metadata' }, { side_data_type: 'Content light level metadata' }],
    },
    {
      index: 1,
      codec_name: 'truehd',
      codec_type: 'audio',
      codec_tag_string: '[0][0][0][0]',
      sample_rate: '48000',
      channels: 8,
      channel_layout: '7.1',
      bits_per_raw_sample: '24',
      disposition: { default: 1, forced: 0, hearing_impaired: 0 },
      tags: { language: 'eng', title: 'TrueHD 7.1' },
    },
    {
      index: 2,
      codec_name: 'aac',
      codec_type: 'audio',
      profile: 'LC',
      channels: 2,
      channel_layout: 'stereo',
      disposition: { default: 0 },
      tags: { language: 'eng', title: 'Stereo', 'BPS-eng': '192000' },
    },
    { index: 3, codec_name: 'ac3', codec_type: 'audio', channels: 6, channel_layout: '5.1(side)', disposition: { default: 0 }, tags: { language: 'fre', title: 'Français' } },
    { index: 4, codec_name: 'subrip', codec_type: 'subtitle', disposition: { default: 0, forced: 0 }, tags: { language: 'eng', title: 'English' } },
    { index: 5, codec_name: 'hdmv_pgs_subtitle', codec_type: 'subtitle', disposition: { default: 0 }, tags: { language: 'eng', title: 'English (PGS)' } },
    { index: 6, codec_name: 'subrip', codec_type: 'subtitle', disposition: { default: 0, forced: 1 }, tags: { language: 'eng', title: 'English (Forced)' } },
    { index: 7, codec_name: 'subrip', codec_type: 'subtitle', disposition: { default: 0, forced: 0 }, tags: { language: 'eng', title: 'English SDH' } },
    { index: 8, codec_name: 'ttf', codec_type: 'attachment', tags: { filename: 'font.ttf' } },
  ],
  chapters: [
    { start_time: '0.000000', end_time: '25.000000', tags: { title: 'Opening' } },
    { start_time: '25.000000', end_time: '50.000000', tags: { title: 'Act II' } },
    { start_time: '50.000000', end_time: '60.000000', tags: { title: 'Credits' } },
  ],
  format: { format_name: 'matroska,webm', duration: '60.000000', bit_rate: '30000000', size: '225000000' },
};

// Dolby Vision profile 8.1 in MP4 (DOVI configuration record side data).
const DV_MP4: FfprobeJson = {
  streams: [
    {
      index: 0,
      codec_name: 'hevc',
      codec_type: 'video',
      codec_tag_string: 'hvc1',
      profile: 'Main 10',
      level: 150,
      width: 3840,
      height: 1608,
      pix_fmt: 'yuv420p10le',
      color_transfer: 'smpte2084',
      avg_frame_rate: '24000/1001',
      bit_rate: '15800000',
      disposition: { default: 1 },
      side_data_list: [
        {
          side_data_type: 'DOVI configuration record',
          dv_version_major: 1,
          dv_profile: 8,
          dv_level: 6,
          rpu_present_flag: 1,
          el_present_flag: 0,
          bl_present_flag: 1,
          dv_bl_signal_compatibility_id: 1,
        },
      ],
    },
    { index: 1, codec_name: 'eac3', codec_type: 'audio', channels: 6, channel_layout: '5.1(side)', disposition: { default: 1 }, tags: { language: 'en' } },
    { index: 2, codec_name: 'mjpeg', codec_type: 'video', width: 600, height: 900, disposition: { default: 0, attached_pic: 1 } },
  ],
  format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '7200.5', bit_rate: '16500000' },
};

describe('ffprobe mapping', () => {
  it('maps an HDR10 MKV', () => {
    const r = mapProbe(HDR10_MKV);
    expect(r.container).toBe('matroska,webm');
    expect(r.durationS).toBe(60);
    expect(r.bitrate).toBe(30_000_000);
    expect(r.chapters).toEqual([
      { start: 0, end: 25, title: 'Opening' },
      { start: 25, end: 50, title: 'Act II' },
      { start: 50, end: 60, title: 'Credits' },
    ]);
    expect(r.streams).toHaveLength(8);
    const [v, a0, a1, a2, s0, s1, s2, s3] = r.streams;
    expect(v).toMatchObject({
      idx: 0, type: 'video', codec: 'hevc', codecTag: null, profile: 'Main 10', level: 153, bitDepth: 10,
      width: 3840, height: 2160, fps: 24, hdr: 'hdr10', isDefault: true, bitrate: 25_000_000,
    });
    expect(a0).toMatchObject({ type: 'audio', codec: 'truehd', channels: 8, channelLayout: '7.1', language: 'eng', title: 'TrueHD 7.1', isDefault: true, bitDepth: 24 });
    expect(a1).toMatchObject({ codec: 'aac', channels: 2, bitrate: 192_000, isDefault: false });
    expect(a2).toMatchObject({ codec: 'ac3', language: 'fre', channels: 6 });
    expect(s0).toMatchObject({ type: 'subtitle', codec: 'subrip', isForced: false, isSdh: false });
    expect(s1).toMatchObject({ codec: 'hdmv_pgs_subtitle' });
    expect(s2).toMatchObject({ isForced: true });
    expect(s3).toMatchObject({ isSdh: true, isForced: false });
  });

  it('maps Dolby Vision and skips cover art', () => {
    const r = mapProbe(DV_MP4);
    expect(r.streams).toHaveLength(2);
    expect(r.streams[0]).toMatchObject({ hdr: 'dv', dvProfile: 8, dvBlCompat: 1, codecTag: 'hvc1', fps: 23.976, bitDepth: 10, bitrate: 15_800_000 });
    expect(r.streams[1]).toMatchObject({ codec: 'eac3', language: 'eng' });
  });

  it('detects HLG, HDR10+ and SDR', () => {
    expect(detectHdr({ index: 0, codec_type: 'video', color_transfer: 'arib-std-b67' }).hdr).toBe('hlg');
    expect(
      detectHdr({
        index: 0,
        codec_type: 'video',
        color_transfer: 'smpte2084',
        side_data_list: [{ side_data_type: 'HDR Dynamic Metadata SMPTE2094-40 (HDR10+)' }],
      }).hdr,
    ).toBe('hdr10plus');
    expect(detectHdr({ index: 0, codec_type: 'video', color_transfer: 'bt709' }).hdr).toBe('sdr');
    expect(detectHdr({ index: 0, codec_type: 'video' }).hdr).toBe('sdr');
  });

  it('infers 8-bit from pix_fmt and handles odd rates', () => {
    const r = mapProbe({
      streams: [{ index: 0, codec_name: 'h264', codec_type: 'video', pix_fmt: 'yuv420p', avg_frame_rate: '0/0', r_frame_rate: '25/1', level: -99 }],
      format: { format_name: 'avi' },
    });
    expect(r.streams[0]).toMatchObject({ bitDepth: 8, fps: 25, level: null });
    expect(r.durationS).toBe(0);
  });

  it('reads interlacing from the field order', () => {
    const v = (field_order?: string) => mapProbe({ streams: [{ index: 0, codec_type: 'video', codec_name: 'mpeg2video', width: 720, height: 576, field_order }] }).streams[0]!.interlaced;
    expect(v('tt')).toBe(true);
    expect(v('tb')).toBe(true);
    expect(v('progressive')).toBe(false);
    expect(v('unknown')).toBeNull();
    expect(v(undefined)).toBeNull();
  });

  it('turns sidecars into external streams', () => {
    const v = '/m/A (2000)/A (2000).mkv';
    const scs = ['A (2000).en.srt', 'A (2000).en.forced.srt', 'A (2000).en.sdh.srt']
      .map((n) => matchSidecar(v, `/m/A (2000)/${n}`))
      .filter((s) => s !== null);
    const rows = sidecarStreams(scs);
    expect(rows.map((r) => [r.idx, r.language, r.isForced, r.isSdh, r.externalPath?.endsWith('.srt')])).toEqual([
      [-1, 'eng', false, false, true],
      [-1, 'eng', true, false, true],
      [-1, 'eng', false, true, true],
    ]);
  });
});

const FIXTURES = process.env.FIXTURES_DIR ?? path.resolve(__dirname, '../../../fixtures/media');
const chroma = path.join(FIXTURES, 'Movies/Chroma Peak (2021) {tmdb-900002}/Chroma Peak (2021).mkv');
const bigBuck = path.join(FIXTURES, 'Movies/Big Buck Test (2008)/Big Buck Test (2008).mp4');
const cfg = loadConfig();
const haveFixtures = fs.existsSync(chroma) && fs.existsSync(bigBuck) && fs.existsSync(cfg.ffprobePath);

describe.skipIf(!haveFixtures)('ffprobe against generated fixtures', () => {
  it('probes the HDR10 MKV', async () => {
    const r = await probeFile(cfg.ffprobePath, chroma, { timeoutMs: 30_000 });
    expect(r.container).toContain('matroska');
    expect(r.durationS).toBeGreaterThan(55);
    const v = r.streams.find((s) => s.type === 'video')!;
    expect(v).toMatchObject({ codec: 'hevc', width: 3840, height: 2160, bitDepth: 10, hdr: 'hdr10' });
    const audio = r.streams.filter((s) => s.type === 'audio');
    expect(audio.map((a) => a.codec)).toEqual(['truehd', 'aac', 'ac3']);
    expect(audio[0]!.channels).toBe(8);
    const subs = r.streams.filter((s) => s.type === 'subtitle');
    expect(subs.map((s) => s.codec)).toEqual(['subrip', 'ass', 'hdmv_pgs_subtitle', 'subrip']);
    expect(subs[3]!.isForced).toBe(true);
    expect(r.chapters.map((c) => c.title)).toEqual(['Opening', 'Act II', 'Credits']);
  });

  it('probes the H.264 MP4', async () => {
    const r = await probeFile(cfg.ffprobePath, bigBuck, { timeoutMs: 30_000 });
    expect(r.container).toContain('mp4');
    const v = r.streams.find((s) => s.type === 'video')!;
    expect(v).toMatchObject({ codec: 'h264', width: 1920, height: 1080, bitDepth: 8, hdr: 'sdr', codecTag: 'avc1' });
    expect(r.streams.find((s) => s.type === 'audio')).toMatchObject({ codec: 'aac', channels: 2, language: 'eng', isDefault: true });
  });

});

describe.skipIf(!fs.existsSync(cfg.ffprobePath))('ffprobe errors', () => {
  it('rejects a missing file with a ProbeError', async () => {
    await expect(probeFile(cfg.ffprobePath, path.join(__dirname, 'does-not-exist.mkv'), { timeoutMs: 30_000 })).rejects.toThrow();
  });
});

describe('probeErrorLine', () => {
  it('picks the telling line and drops the decoder prefix', async () => {
    const { probeErrorLine } = await import('../src/library/probe');
    const stderr = [
      'ffprobe version 7.0 Copyright (c) 2007-2024',
      '[mov,mp4,m4a,3gp,3g2,mj2 @ 0x55d0c1a2b3c0] moov atom not found',
      '/media/Extraordinary/S01E01.mp4: Invalid data found when processing input',
    ].join('\n');
    expect(probeErrorLine(stderr)).toMatch(/moov atom not found|Invalid data/);
    expect(probeErrorLine(stderr)).not.toContain('@ 0x');
  });

  it('spots an unfinished download that starts with zeros, and drops a Windows prefix and the path', async () => {
    const { probeErrorLine } = await import('../src/library/probe');
    const zeros = [
      '[matroska,webm @ 000002177908d3c0] 0x00 at pos 0 (0x0) invalid as first byte of an EBML number',
      '[matroska,webm @ 000002177908d3c0] EBML header parsing failed',
      'F:\\TV\\Severance\\S02E02.mkv: Invalid data found when processing input',
    ].join('\r\n');
    expect(probeErrorLine(zeros)).toMatch(/starts with empty data/);
    expect(probeErrorLine('F:\\TV\\Show\\S01E01.mkv: Invalid data found when processing input')).toBe('Invalid data found when processing input');
    expect(probeErrorLine('/media/TV/S01E01.mp4: Invalid data found when processing input')).toBe('Invalid data found when processing input');
    expect(probeErrorLine('[mov,mp4 @ 000001b91b165400] moov atom not found')).toBe('moov atom not found');
  });
});
