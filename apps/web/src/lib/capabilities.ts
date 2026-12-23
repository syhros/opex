/**
 * Client capability detection → CapabilityProfile (shared type) sent to POST /api/playback/sessions.
 *
 * Probing always wins: the UA only selects a starting profile (IOS_SAFARI_PROFILE on iPhone/iPad),
 * and every codec / container / HDR flag is then confirmed with canPlayType / MediaSource.isTypeSupported.
 */
import {
  BASELINE_PROFILE,
  IOS_SAFARI_PROFILE,
  NATIVE_MPV_PROFILE,
  type AudioCodec,
  type CapabilityProfile,
  type OfflineAudioCodec,
  type OfflineDevice,
  type VideoCodec,
} from '@opex/shared';
import { getNativeBridge } from './native';

export interface ProbeEnv {
  /** A <video> element (or anything with canPlayType). */
  video: Pick<HTMLVideoElement, 'canPlayType'> | null;
  /** MediaSource / ManagedMediaSource constructor (only isTypeSupported is used). */
  mediaSource: { isTypeSupported(type: string): boolean } | null;
  matchMedia: ((query: string) => { matches: boolean }) | null;
  userAgent: string;
  maxTouchPoints: number;
}

export const CODEC_PROBES = {
  h264: 'video/mp4; codecs="avc1.640028"',
  hevc: 'video/mp4; codecs="hvc1.1.6.L120.90"',
  hevcHev1: 'video/mp4; codecs="hev1.1.6.L120.90"',
  hevcMain10: 'video/mp4; codecs="hvc1.2.4.L153.B0"',
  av1: 'video/mp4; codecs="av01.0.08M.08"',
  av1Main10: 'video/mp4; codecs="av01.0.13M.10"',
  vp9: 'video/webm; codecs="vp9"',
  vp9mp4: 'video/mp4; codecs="vp09.00.10.08"',
  dolbyVision: 'video/mp4; codecs="dvh1.05.06"',
  aac: 'audio/mp4; codecs="mp4a.40.2"',
  ac3: 'audio/mp4; codecs="ac-3"',
  eac3: 'audio/mp4; codecs="ec-3"',
  opus: 'audio/mp4; codecs="opus"',
  opusWebm: 'audio/webm; codecs="opus"',
  flac: 'audio/mp4; codecs="flac"',
  mp3: 'audio/mpeg',
  mp3mp4: 'audio/mp4; codecs="mp4a.6B"',
  alac: 'audio/mp4; codecs="alac"',
  vorbis: 'audio/webm; codecs="vorbis"',
  hls: 'application/vnd.apple.mpegurl',
  hlsAlt: 'audio/mpegurl',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
} as const;

export function isIOSUserAgent(ua: string, maxTouchPoints: number): boolean {
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1);
}

export function detectCapabilities(env: ProbeEnv): CapabilityProfile {
  const ios = isIOSUserAgent(env.userAgent, env.maxTouchPoints);
  const base: CapabilityProfile = ios ? IOS_SAFARI_PROFILE : BASELINE_PROFILE;

  // Without a probe surface (SSR, odd webviews) fall back to the hinted profile.
  if (!env.video || typeof env.video.canPlayType !== 'function') return { ...base };

  const native = (t: string) => {
    try {
      const r = env.video!.canPlayType(t);
      return r === 'probably' || r === 'maybe';
    } catch {
      return false;
    }
  };
  const mse = (t: string) => {
    try {
      return !!env.mediaSource && env.mediaSource.isTypeSupported(t);
    } catch {
      return false;
    }
  };
  const any = (...types: string[]) => types.some((t) => native(t) || mse(t));

  const hlsNative = native(CODEC_PROBES.hls) || native(CODEC_PROBES.hlsAlt);
  const hasMse = !!env.mediaSource;
  // Inside HLS: the native player decodes what canPlayType reports; hls.js needs MSE support.
  const inHls = (...types: string[]) => types.some((t) => (hlsNative ? native(t) || mse(t) : mse(t)));

  const videoCodecs: VideoCodec[] = [];
  if (any(CODEC_PROBES.h264)) videoCodecs.push('h264');
  const hevc = any(CODEC_PROBES.hevc, CODEC_PROBES.hevcHev1);
  if (hevc) videoCodecs.push('hevc');
  if (any(CODEC_PROBES.av1)) videoCodecs.push('av1');
  if (any(CODEC_PROBES.vp9, CODEC_PROBES.vp9mp4)) videoCodecs.push('vp9');
  // Every browser that can play video at all decodes baseline H.264; trust that if probes are silent.
  if (videoCodecs.length === 0) videoCodecs.push('h264');

  const audio: [AudioCodec, boolean, boolean][] = [
    // codec, direct-play support, inside-fMP4-HLS support
    ['aac', any(CODEC_PROBES.aac), inHls(CODEC_PROBES.aac)],
    ['mp3', any(CODEC_PROBES.mp3, CODEC_PROBES.mp3mp4), inHls(CODEC_PROBES.mp3mp4)],
    ['ac3', any(CODEC_PROBES.ac3), inHls(CODEC_PROBES.ac3)],
    ['eac3', any(CODEC_PROBES.eac3), inHls(CODEC_PROBES.eac3)],
    ['opus', any(CODEC_PROBES.opus, CODEC_PROBES.opusWebm), inHls(CODEC_PROBES.opus)],
    ['flac', any(CODEC_PROBES.flac), inHls(CODEC_PROBES.flac)],
    ['alac', any(CODEC_PROBES.alac), inHls(CODEC_PROBES.alac)],
    ['vorbis', any(CODEC_PROBES.vorbis), false],
  ];
  const audioCodecs = audio.filter(([, d]) => d).map(([c]) => c);
  const hlsAudioCodecs = audio.filter(([, , h]) => h).map(([c]) => c);
  if (audioCodecs.length === 0) audioCodecs.push('aac');
  if (hlsAudioCodecs.length === 0) hlsAudioCodecs.push('aac');

  const directContainers: CapabilityProfile['directContainers'] = [];
  if (native(CODEC_PROBES.mp4)) directContainers.push('mp4');
  if (native(CODEC_PROBES.mov)) directContainers.push('mov');
  if (native(CODEC_PROBES.webm)) directContainers.push('webm');
  if (native(CODEC_PROBES.mkv)) directContainers.push('mkv');
  if (directContainers.length === 0) directContainers.push('mp4');

  const hevcTenBit = hevc && any(CODEC_PROBES.hevcMain10);
  const hdrDisplay = !!env.matchMedia?.('(dynamic-range: high)').matches;
  // HDR output also needs a 10-bit-capable codec path (HEVC Main10, AV1 or VP9 profile 2).
  const hdr = hdrDisplay && (hevcTenBit || videoCodecs.includes('av1') || videoCodecs.includes('vp9'));
  const dolbyVision = hdr && native(CODEC_PROBES.dolbyVision);

  const multichannel = audioCodecs.includes('ac3') || audioCodecs.includes('eac3');
  const maxAudioChannels = ios ? base.maxAudioChannels : multichannel ? 8 : 6;
  const fourK = hevc || videoCodecs.includes('av1') || videoCodecs.includes('vp9') || ios;

  return {
    name: profileName(env.userAgent, ios, hlsNative),
    hlsNative,
    mse: hasMse,
    directContainers,
    videoCodecs,
    hevcTenBit,
    h264TenBit: false,
    hdr,
    dolbyVision,
    audioCodecs,
    hlsAudioCodecs,
    maxAudioChannels,
    maxWidth: fourK ? 3840 : 1920,
    maxHeight: fourK ? 2160 : 1080,
    // iPhone: native fullscreen only shows subtitles delivered in the HLS manifest.
    subtitlesRequireHls: ios && hlsNative,
    anyFormat: false,
    imageSubtitles: false,
    selectsTracks: false,
  };
}

function profileName(ua: string, ios: boolean, hlsNative: boolean): string {
  if (ios) return 'ios-safari';
  if (/Edg\//.test(ua)) return 'edge';
  if (/Firefox\//.test(ua)) return 'firefox';
  if (/Chrome\//.test(ua)) return 'chrome';
  if (hlsNative && /Safari\//.test(ua)) return 'safari';
  return 'browser';
}

/**
 * What this device plays from a file it has saved ("Original video" downloads). Asked of the
 * <video> element only: what MediaSource decodes (streams, through hls.js) says nothing about
 * files. HEVC, 10-bit and an HDR screen are separate questions: a device can have any without the next.
 */
export function detectOfflineDevice(env: ProbeEnv): OfflineDevice {
  const plays = (t: string) => {
    try {
      return !!env.video && ['probably', 'maybe'].includes(env.video.canPlayType(t));
    } catch {
      return false;
    }
  };
  const hevc = plays(CODEC_PROBES.hevc); // tagged hvc1, as the copies are
  const hevcTenBit = hevc && plays(CODEC_PROBES.hevcMain10);
  const av1 = plays(CODEC_PROBES.av1Main10);
  const audio: [OfflineAudioCodec, string][] = [
    ['aac', CODEC_PROBES.aac],
    ['mp3', CODEC_PROBES.mp3mp4],
    ['ac3', CODEC_PROBES.ac3],
    ['eac3', CODEC_PROBES.eac3],
    ['alac', CODEC_PROBES.alac],
  ];
  return {
    hevc,
    hevcTenBit,
    av1,
    hdr: (hevcTenBit || av1) && !!env.matchMedia?.('(dynamic-range: high)').matches,
    fourK: hevcTenBit || av1 || isIOSUserAgent(env.userAgent, env.maxTouchPoints),
    audio: audio.filter(([codec, t]) => codec === 'aac' || plays(t)).map(([codec]) => codec),
  };
}

let cached: CapabilityProfile | null = null;

/** Detect once per page load in the real browser. In the desktop app, mpv plays everything. */
export function getCapabilities(): CapabilityProfile {
  if (cached) return cached;
  if (getNativeBridge()) return (cached = { ...NATIVE_MPV_PROFILE });
  return (cached = detectCapabilities(browserEnv()));
}

/** Asked each time: plugging in a screen changes whether HDR shows. */
export function getOfflineDevice(): OfflineDevice {
  return detectOfflineDevice(browserEnv());
}

function browserEnv(): ProbeEnv {
  const w = window;
  const g = globalThis as typeof globalThis & { ManagedMediaSource?: { isTypeSupported(t: string): boolean } };
  const video = document.createElement('video');
  return {
    video,
    mediaSource: (typeof g.MediaSource !== 'undefined' ? g.MediaSource : undefined) ?? g.ManagedMediaSource ?? null,
    matchMedia: typeof w.matchMedia === 'function' ? (q) => w.matchMedia(q) : null,
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
  };
}

/** Can this browser play HLS by itself (Safari / iOS)? */
export function canPlayNativeHls(video: HTMLVideoElement): boolean {
  return video.canPlayType(CODEC_PROBES.hls) !== '';
}

/**
 * Native HLS only where it is the better player: Apple's (iOS fullscreen needs it, and it
 * shows WebVTT renditions), or when there's no MSE for hls.js. Chrome now plays HLS natively
 * too, but exposes no subtitle renditions, so hls.js wins there.
 */
export function preferNativeHls(canNative: boolean, vendor: string, hasMse: boolean): boolean {
  if (!canNative) return false;
  return /apple/i.test(vendor) || !hasMse;
}

export function shouldUseNativeHls(video: HTMLVideoElement): boolean {
  const w = window as unknown as { MediaSource?: unknown; ManagedMediaSource?: unknown };
  return preferNativeHls(canPlayNativeHls(video), navigator.vendor ?? '', !!(w.MediaSource || w.ManagedMediaSource));
}
