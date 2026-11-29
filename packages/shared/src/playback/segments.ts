/** Pure HLS segment planning (see docs/adr/0002). */

export const TARGET_SEGMENT_S = 4;

export interface SegmentPlan {
  /** Segment start times in seconds; segment i = [starts[i], starts[i+1] ?? duration). */
  starts: number[];
  durationS: number;
}

/** Fixed-length plan for transcodes (keyframes are forced on the boundaries). */
export function planFixedSegments(durationS: number, segS = TARGET_SEGMENT_S): SegmentPlan {
  const starts: number[] = [];
  const n = Math.max(1, Math.ceil(durationS / segS - 1e-6));
  for (let i = 0; i < n; i++) starts.push(round3(i * segS));
  // Avoid a tiny final segment (< 0.5s): merge it into the previous one.
  if (starts.length > 1 && durationS - starts[starts.length - 1]! < 0.5) starts.pop();
  return { starts, durationS };
}

/**
 * Remux plan from source keyframes: cut at the first keyframe at least
 * `segS` after the previous cut. The first segment starts at 0 (or the
 * first keyframe).
 */
export function planKeyframeSegments(keyframes: number[], durationS: number, segS = TARGET_SEGMENT_S): SegmentPlan {
  const kf = [...keyframes].filter((k) => k >= 0 && k < durationS).sort((a, b) => a - b);
  if (kf.length === 0) return { starts: [0], durationS };
  const starts: number[] = [round3(Math.min(kf[0]!, 0))];
  let last = starts[0]!;
  for (const k of kf) {
    if (k - last >= segS - 1e-3) {
      starts.push(round3(k));
      last = k;
    }
  }
  if (starts.length > 1 && durationS - starts[starts.length - 1]! < 0.5) starts.pop();
  return { starts, durationS };
}

export function segmentDuration(plan: SegmentPlan, i: number): number {
  const start = plan.starts[i] ?? 0;
  const end = plan.starts[i + 1] ?? plan.durationS;
  return Math.max(0, end - start);
}

/** Index of the segment containing time t. */
export function segmentAt(plan: SegmentPlan, t: number): number {
  let lo = 0;
  let hi = plan.starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (plan.starts[mid]! <= t + 1e-6) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export function buildMediaPlaylist(
  plan: SegmentPlan,
  opts: { initUri: string; segmentUri: (i: number) => string },
): string {
  const durations = plan.starts.map((_, i) => segmentDuration(plan, i));
  const target = Math.ceil(Math.max(...durations, 1));
  const lines = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    `#EXT-X-TARGETDURATION:${target}`,
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXT-X-INDEPENDENT-SEGMENTS',
    `#EXT-X-MAP:URI="${opts.initUri}"`,
  ];
  durations.forEach((d, i) => {
    lines.push(`#EXTINF:${d.toFixed(6)},`, opts.segmentUri(i));
  });
  lines.push('#EXT-X-ENDLIST', '');
  return lines.join('\n');
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
