import { z } from 'zod';

export const videoCodecSchema = z.enum(['h264', 'hevc', 'av1', 'vp9']);
export const audioCodecSchema = z.enum([
  'aac',
  'mp3',
  'ac3',
  'eac3',
  'opus',
  'flac',
  'alac',
  'vorbis',
  'truehd',
  'dts',
  'pcm',
]);
export const containerSchema = z.enum(['mp4', 'mov', 'webm', 'mkv']);

export const capabilityProfileSchema = z.object({
  name: z.string().max(64),
  /** Safari/iOS: <video> plays application/vnd.apple.mpegurl itself. */
  hlsNative: z.boolean(),
  /** MediaSource available (hls.js path). */
  mse: z.boolean(),
  /** Containers the browser can direct-play via progressive download. */
  directContainers: z.array(containerSchema),
  /** Video codecs playable (direct and inside fMP4 HLS). */
  videoCodecs: z.array(videoCodecSchema),
  /** HEVC Main10 decodable. */
  hevcTenBit: z.boolean(),
  /** H.264 High 10 (Hi10P) decodable — essentially never in browsers. */
  h264TenBit: z.boolean().default(false),
  /** Display path supports HDR10/HLG (no tone mapping needed). */
  hdr: z.boolean(),
  dolbyVision: z.boolean().default(false),
  /** Audio codecs for direct play. */
  audioCodecs: z.array(audioCodecSchema),
  /** Audio codecs usable inside fMP4 HLS segments. */
  hlsAudioCodecs: z.array(audioCodecSchema),
  maxAudioChannels: z.number().int().min(1).max(16),
  maxWidth: z.number().int().positive(),
  maxHeight: z.number().int().positive(),
  /**
   * iOS: the native fullscreen player only renders subtitles that come
   * through the HLS manifest, so subtitles force an HLS path.
   */
  subtitlesRequireHls: z.boolean().default(false),
  /**
   * Native player (the desktop app's mpv): it opens any container and decodes any video or
   * audio codec, so the container/codec lists don't limit direct play. They still describe
   * what it accepts inside HLS when a quality cap forces a transcode.
   */
  anyFormat: z.boolean().default(false),
  /** Shows image subtitles (PGS, VobSub, DVB) itself, so they don't force burn-in. */
  imageSubtitles: z.boolean().default(false),
  /** Switches audio tracks inside the source file, so a non-default track can direct-play. */
  selectsTracks: z.boolean().default(false),
});
export type CapabilityProfile = z.infer<typeof capabilityProfileSchema>;
export type VideoCodec = z.infer<typeof videoCodecSchema>;
export type AudioCodec = z.infer<typeof audioCodecSchema>;

/** Built-in profile for iPhone Safari (iOS 17+, iPhone 12 or later). */
export const IOS_SAFARI_PROFILE: CapabilityProfile = {
  name: 'ios-safari',
  hlsNative: true,
  mse: false,
  directContainers: ['mp4', 'mov'],
  videoCodecs: ['h264', 'hevc'],
  hevcTenBit: true,
  h264TenBit: false,
  hdr: true,
  dolbyVision: false,
  audioCodecs: ['aac', 'mp3', 'ac3', 'eac3', 'alac', 'flac'],
  hlsAudioCodecs: ['aac', 'ac3', 'eac3', 'alac', 'flac'],
  maxAudioChannels: 8,
  maxWidth: 3840,
  maxHeight: 2160,
  subtitlesRequireHls: true,
  anyFormat: false,
  imageSubtitles: false,
  selectsTracks: false,
};

/** Desktop Chrome/Edge on a typical SDR monitor. */
export const CHROME_DESKTOP_PROFILE: CapabilityProfile = {
  name: 'chrome',
  hlsNative: false,
  mse: true,
  directContainers: ['mp4', 'webm'],
  videoCodecs: ['h264', 'vp9', 'av1'],
  hevcTenBit: false,
  h264TenBit: false,
  hdr: false,
  dolbyVision: false,
  audioCodecs: ['aac', 'mp3', 'opus', 'flac', 'vorbis'],
  hlsAudioCodecs: ['aac', 'mp3', 'opus', 'flac'],
  maxAudioChannels: 6,
  maxWidth: 3840,
  maxHeight: 2160,
  subtitlesRequireHls: false,
  anyFormat: false,
  imageSubtitles: false,
  selectsTracks: false,
};

/** Conservative profile used when nothing else is known. */
export const BASELINE_PROFILE: CapabilityProfile = {
  name: 'baseline',
  hlsNative: false,
  mse: true,
  directContainers: ['mp4'],
  videoCodecs: ['h264'],
  hevcTenBit: false,
  h264TenBit: false,
  hdr: false,
  dolbyVision: false,
  audioCodecs: ['aac', 'mp3'],
  hlsAudioCodecs: ['aac'],
  maxAudioChannels: 2,
  maxWidth: 1920,
  maxHeight: 1080,
  subtitlesRequireHls: false,
  anyFormat: false,
  imageSubtitles: false,
  selectsTracks: false,
};

/**
 * The opex desktop app: playback goes through mpv, which direct-plays every file the server
 * can probe — HEVC 10-bit, HDR/Dolby Vision (tone mapped by mpv itself when the display is
 * SDR), TrueHD/DTS-HD, PGS. When a quality cap forces a transcode it plays the HLS stream.
 */
export const NATIVE_MPV_PROFILE: CapabilityProfile = {
  name: 'native-mpv',
  hlsNative: true,
  mse: false,
  directContainers: ['mp4', 'mov', 'webm', 'mkv'],
  videoCodecs: ['h264', 'hevc', 'av1', 'vp9'],
  hevcTenBit: true,
  h264TenBit: true,
  hdr: true,
  dolbyVision: true,
  audioCodecs: ['aac', 'mp3', 'ac3', 'eac3', 'opus', 'flac', 'alac', 'vorbis', 'truehd', 'dts', 'pcm'],
  hlsAudioCodecs: ['aac', 'mp3', 'ac3', 'eac3', 'opus', 'flac', 'alac'],
  maxAudioChannels: 16,
  maxWidth: 7680,
  maxHeight: 4320,
  subtitlesRequireHls: false,
  anyFormat: true,
  imageSubtitles: true,
  selectsTracks: true,
};
