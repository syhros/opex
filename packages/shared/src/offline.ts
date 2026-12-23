/**
 * Offline copies: an MP4 the server makes for a phone or tablet to keep, plus the film's text
 * subtitles as WebVTT. Either converted to what every phone plays (H.264 + stereo AAC), or, with
 * "Original video", the picture as it is for a device that says it can play it.
 */
import { z } from 'zod';
import type { CapabilityProfile } from './capabilities';

export const offlineQualitySchema = z.enum(['original', 'high', 'standard', 'saver']);
export type OfflineQuality = z.infer<typeof offlineQualitySchema>;
/** The qualities that convert the picture. */
export type OfflineStepId = Exclude<OfflineQuality, 'original'>;

export interface OfflineQualityStep {
  id: OfflineStepId;
  label: string;
  note: string;
  /** Cap for video + audio, bits per second. */
  bitrate: number;
  maxHeight: number;
}

export const OFFLINE_QUALITIES: OfflineQualityStep[] = [
  { id: 'high', label: 'High', note: '1080p', bitrate: 5_000_000, maxHeight: 1080 },
  { id: 'standard', label: 'Standard', note: '720p', bitrate: 2_500_000, maxHeight: 720 },
  { id: 'saver', label: 'Data saver', note: '480p', bitrate: 1_200_000, maxHeight: 480 },
];

/** What "Original video" makes when a title can't be kept as it is. */
export const ORIGINAL_FALLBACK: OfflineStepId = 'high';

/**
 * "Original video" keeps a picture (and its sound) up to this bitrate: 7.2 GB an hour. It takes
 * in the 4K files streaming services make (about 15 Mbps) and leaves out disc remuxes (20 to 90),
 * which are converted: tens of gigabytes don't belong on a phone (audit decision D24).
 */
export const ORIGINAL_MAX_BITRATE = 16_000_000;

export function offlineQuality(id: OfflineQuality): OfflineQualityStep {
  const step = id === 'original' ? ORIGINAL_FALLBACK : id;
  return OFFLINE_QUALITIES.find((q) => q.id === step) ?? OFFLINE_QUALITIES[1]!;
}

export function offlineQualityLabel(id: OfflineQuality): string {
  return id === 'original' ? 'Original video' : offlineQuality(id).label;
}

/** Sound that can be kept beside the original picture, when the device plays it from an MP4. */
export const offlineAudioCodecSchema = z.enum(['aac', 'mp3', 'ac3', 'eac3', 'alac']);
export type OfflineAudioCodec = z.infer<typeof offlineAudioCodecSchema>;

/** What this device says it plays from a file (not from a stream: see detectOfflineDevice). */
export const offlineDeviceSchema = z.object({
  hevc: z.boolean(),
  hevcTenBit: z.boolean(),
  av1: z.boolean().default(false),
  /** The screen shows HDR. */
  hdr: z.boolean(),
  /** Decodes 4K. */
  fourK: z.boolean(),
  audio: z.array(offlineAudioCodecSchema).max(8),
});
export type OfflineDevice = z.infer<typeof offlineDeviceSchema>;

/** What a device keeps as it is with "Original video". Dolby Vision plays from its HDR10 layer, if it has one. */
export function originalProfile(device: OfflineDevice): CapabilityProfile {
  const audio = device.audio.length > 0 ? device.audio : (['aac'] as OfflineAudioCodec[]);
  return {
    name: 'offline-original',
    hlsNative: true, // Safari's rule for HEVC in a file: it must be tagged hvc1
    mse: true,
    directContainers: ['mp4'],
    videoCodecs: ['h264', ...(device.hevc ? (['hevc'] as const) : []), ...(device.av1 ? (['av1'] as const) : [])],
    hevcTenBit: device.hevc && device.hevcTenBit,
    h264TenBit: false,
    hdr: device.hdr,
    dolbyVision: false,
    audioCodecs: audio,
    hlsAudioCodecs: audio,
    maxAudioChannels: 8,
    maxWidth: device.fourK ? 4096 : 1920,
    maxHeight: device.fourK ? 2304 : 1200,
    subtitlesRequireHls: false,
    anyFormat: false,
    imageSubtitles: false,
    selectsTracks: false,
  };
}

/** Rough size of a copy, bytes: what the Download picker shows before anything is made. */
export function offlineSizeEstimate(durationS: number, q: OfflineQuality, sourceBitrate?: number | null): number {
  const cap = offlineQuality(q).bitrate;
  const bps = sourceBitrate && sourceBitrate > 0 ? Math.min(cap, sourceBitrate) : cap;
  return Math.round((bps / 8) * Math.max(0, durationS));
}

/** What every phone plays from a file: H.264 and stereo AAC in MP4, no HDR. */
export function offlineProfile(q: OfflineQuality): CapabilityProfile {
  const step = offlineQuality(q);
  return {
    name: `offline-${q}`,
    hlsNative: false,
    mse: true,
    directContainers: ['mp4'],
    videoCodecs: ['h264'],
    hevcTenBit: false,
    h264TenBit: false,
    hdr: false,
    dolbyVision: false,
    audioCodecs: ['aac'],
    hlsAudioCodecs: ['aac'],
    maxAudioChannels: 2,
    maxWidth: Math.round((step.maxHeight * 16) / 9),
    maxHeight: step.maxHeight,
    subtitlesRequireHls: false,
    anyFormat: false,
    imageSubtitles: false,
    selectsTracks: false,
  };
}

export const offlinePrepareSchema = z.object({
  itemId: z.number().int().positive(),
  quality: offlineQualitySchema.default('standard'),
  /** For "Original video". Without it, only what every phone plays is kept as it is. */
  device: offlineDeviceSchema.optional(),
});
export type OfflinePrepareInput = z.infer<typeof offlinePrepareSchema>;

export const offlinePlanSchema = z.object({
  itemIds: z.array(z.number().int().positive()).min(1).max(500),
  device: offlineDeviceSchema,
});

/**
 * Why "Original video" converts a title after all: this device can't play it, it's over
 * ORIGINAL_MAX_BITRATE, or the picture needs work on any device (interlaced, Dolby Vision
 * without an HDR10 layer).
 */
export type OriginalWhy = 'device' | 'size' | 'format';

/** What each choice in the Download picker would make of one title. */
export interface OfflinePlan {
  itemId: number;
  /** Estimated size of the copy, bytes. */
  sizes: Record<OfflineQuality, number>;
  original: {
    /** The picture is kept as it is. */
    kept: boolean;
    /** The sound has to be converted. */
    convertsAudio: boolean;
    why: OriginalWhy | null;
    /** The bitrate a kept copy has (or would have), bits per second. */
    bitrate: number | null;
  };
}

export interface OfflineSubtitle {
  streamId: number;
  label: string;
  language: string | null;
  forced: boolean;
  /** WebVTT, same origin. */
  url: string;
}

export interface OfflineJob {
  /** Stable for item + file + quality + audio track. */
  key: string;
  itemId: number;
  quality: OfflineQuality;
  /** What was made: "Original video" is the fallback quality when the title couldn't be kept. */
  madeAs: OfflineQuality;
  state: 'queued' | 'preparing' | 'ready' | 'failed';
  /** 0–1 while preparing. */
  progress: number;
  /** Bytes, once ready. */
  size: number | null;
  /** The MP4 (HTTP ranges), once ready. */
  url: string | null;
  durationS: number;
  /** "Copy" when the server only repackages, else what it converts. */
  summary: string;
  subtitles: OfflineSubtitle[];
  error: string | null;
}
