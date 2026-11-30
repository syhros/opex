/**
 * Offline copies: an ordinary MP4 (H.264 + stereo AAC) the server makes for a phone to keep,
 * plus the film's text subtitles as WebVTT.
 */
import { z } from 'zod';
import type { CapabilityProfile } from './capabilities';

export const offlineQualitySchema = z.enum(['high', 'standard', 'saver']);
export type OfflineQuality = z.infer<typeof offlineQualitySchema>;

export interface OfflineQualityStep {
  id: OfflineQuality;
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

export function offlineQuality(id: OfflineQuality): OfflineQualityStep {
  return OFFLINE_QUALITIES.find((q) => q.id === id) ?? OFFLINE_QUALITIES[1]!;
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
});
export type OfflinePrepareInput = z.infer<typeof offlinePrepareSchema>;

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
