/**
 * Settings → Server → Usage: CPU, memory, network and GPU over time, for the whole machine and
 * for opex (the server plus the ffmpeg processes it runs). Sampled every 10 seconds, kept 7 days.
 */

export const USAGE_SAMPLE_S = 10;
export const USAGE_KEEP_S = 7 * 24 * 60 * 60;

export const USAGE_RANGES = [
  { id: '15m', seconds: 15 * 60, label: '15 min' },
  { id: '1h', seconds: 60 * 60, label: '1 hour' },
  { id: '2h', seconds: 2 * 60 * 60, label: '2 hours' },
  { id: '6h', seconds: 6 * 60 * 60, label: '6 hours' },
  { id: '12h', seconds: 12 * 60 * 60, label: '12 hours' },
  { id: '1d', seconds: 24 * 60 * 60, label: '1 day' },
  { id: '3d', seconds: 3 * 24 * 60 * 60, label: '3 days' },
  { id: '7d', seconds: 7 * 24 * 60 * 60, label: '7 days' },
] as const;
export type UsageRange = (typeof USAGE_RANGES)[number]['id'];
export const USAGE_RANGE_IDS = USAGE_RANGES.map((r) => r.id) as [UsageRange, ...UsageRange[]];

/** Intervals that read well on a time axis (seconds), all multiples of the 10 s sample. */
const STEPS = [10, 20, 30, 40, 60, 90, 120, 180, 240, 300, 360, 480, 600, 720, 900, 1200, 1800, 2700, 3600, 5400, 7200, 10800];

/** The finest tidy interval that splits a range into at most 100 points (so 80–100 of them). */
export function usageInterval(rangeS: number): number {
  return STEPS.find((s) => Math.ceil(rangeS / s) <= 100) ?? STEPS[STEPS.length - 1]!;
}

/** System and opex values per point; null where there's no sample (opex wasn't running). */
export interface UsageSeries {
  system: (number | null)[];
  opex: (number | null)[];
}

export interface UsageResponse {
  range: UsageRange;
  intervalS: number;
  /** Start of each point (unix seconds), evenly spaced, oldest first. */
  t: number[];
  /** Percent of the whole machine (all cores). */
  cpu: UsageSeries;
  /** Bytes in use. */
  memory: UsageSeries;
  /** Bytes per second. */
  netIn: UsageSeries;
  netOut: UsageSeries;
  /** Percent busy of the GPU's video encoder and decoder (what transcoding uses); opex's is its
   * own ffmpeg only. null when this machine's GPU can't be read (NVIDIA only). */
  gpu: { encode: UsageSeries; decode: UsageSeries } | null;
  machine: {
    cpus: number;
    cpuModel: string;
    memTotal: number;
    gpu: string | null;
    /** Can the machine's own network traffic be read here? */
    systemNet: boolean;
  };
}
