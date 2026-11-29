import { z } from 'zod';

export const qualityIdSchema = z.enum(['auto', 'original', '20', '16', '12', '8', '4', '2', '1']);
export type QualityId = z.infer<typeof qualityIdSchema>;

export interface QualityStep {
  id: Exclude<QualityId, 'auto' | 'original'>;
  label: string;
  bitrate: number;
  /** Max output height for H.264 targets. */
  maxHeight: number;
  /** Max output height when the target codec is HEVC. */
  maxHeightHevc: number;
}

export const QUALITY_LADDER: QualityStep[] = [
  { id: '20', label: '20 Mbps', bitrate: 20_000_000, maxHeight: 1080, maxHeightHevc: 2160 },
  { id: '16', label: '16 Mbps', bitrate: 16_000_000, maxHeight: 1080, maxHeightHevc: 2160 },
  { id: '12', label: '12 Mbps', bitrate: 12_000_000, maxHeight: 1080, maxHeightHevc: 1080 },
  { id: '8', label: '8 Mbps', bitrate: 8_000_000, maxHeight: 1080, maxHeightHevc: 1080 },
  { id: '4', label: '4 Mbps', bitrate: 4_000_000, maxHeight: 720, maxHeightHevc: 720 },
  { id: '2', label: '2 Mbps', bitrate: 2_000_000, maxHeight: 480, maxHeightHevc: 480 },
  { id: '1', label: '1 Mbps', bitrate: 1_000_000, maxHeight: 360, maxHeightHevc: 360 },
];

export const QUALITY_OPTIONS: { id: QualityId; label: string }[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'original', label: 'Original' },
  ...QUALITY_LADDER.map((q) => ({ id: q.id, label: q.label })),
];

export function qualityStep(id: QualityId): QualityStep | null {
  return QUALITY_LADDER.find((q) => q.id === id) ?? null;
}

/** Bitrate cap for a quality id; null = no cap (Original). */
export function qualityBitrate(id: QualityId): number | null {
  return qualityStep(id)?.bitrate ?? null;
}

/**
 * Auto quality: pick the highest step whose bitrate fits within ~70% of the
 * measured throughput (bits/s). Falls back to 8 Mbps with no sample.
 * When the link easily carries the file itself (the same PC, a home network), Auto plays
 * the original: its average bitrate plus 25% for busy scenes must fit in that budget.
 */
export function autoQuality(measuredBps: number | null | undefined, sourceBitrate?: number | null): Exclude<QualityId, 'auto'> {
  if (!measuredBps || !Number.isFinite(measuredBps) || measuredBps <= 0) return '8';
  const budget = measuredBps * 0.7;
  if (sourceBitrate && Number.isFinite(sourceBitrate) && sourceBitrate > 0 && sourceBitrate * 1.25 <= budget) return 'original';
  const step = QUALITY_LADDER.find((q) => q.bitrate <= budget);
  return step ? step.id : '1';
}

/** Next lower step (used by Auto after repeated stalls). */
export function stepDown(id: Exclude<QualityId, 'auto'>, sourceBitrate?: number | null): Exclude<QualityId, 'auto'> {
  if (id === 'original') {
    const src = sourceBitrate ?? 40_000_000;
    const lower = QUALITY_LADDER.find((q) => q.bitrate < src);
    return lower ? lower.id : '1';
  }
  const idx = QUALITY_LADDER.findIndex((q) => q.id === id);
  const next = QUALITY_LADDER[Math.min(idx + 1, QUALITY_LADDER.length - 1)];
  return next ? next.id : '1';
}
