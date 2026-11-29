/** Map a chosen subtitle stream to a native TextTrack / hls.js subtitle index. */
import { normalizeLang, type SubtitleDelivery } from '@opex/shared';

export interface TrackLike {
  kind: string;
  label: string;
  language: string;
  mode?: string;
}

export function isSubtitleKind(kind: string): boolean {
  return kind === 'subtitles' || kind === 'captions' || kind === 'forced';
}

/**
 * Index into `tracks` (already filtered to subtitle kinds) for `streamId`, or -1.
 * When counts line up, order wins (manifest/track order = session.subtitles order);
 * otherwise fall back to label, then language.
 */
export function matchSubtitleTrack(tracks: readonly TrackLike[], subs: readonly SubtitleDelivery[], streamId: number | null): number {
  if (streamId == null) return -1;
  const subIdx = subs.findIndex((s) => s.streamId === streamId);
  if (subIdx < 0) return -1;
  const sub = subs[subIdx]!;
  if (tracks.length === subs.length) return subIdx;
  const byLabel = tracks.findIndex((t) => t.label === sub.label);
  if (byLabel >= 0) return byLabel;
  const want = normalizeLang(sub.language);
  const sameLang = tracks.map((t, i) => [t, i] as const).filter(([t]) => normalizeLang(t.language) === want);
  if (sameLang.length === 0) return -1;
  // Among same-language subs, keep relative order (e.g. forced vs full).
  const nth = subs.filter((s) => normalizeLang(s.language) === want).indexOf(sub);
  return (sameLang[Math.max(0, Math.min(nth, sameLang.length - 1))] ?? sameLang[0]!)[1];
}

/** Index of the subtitle in the hls.js subtitle track list (HLS renditions only, vttUrl === null). */
export function hlsSubtitleIndex(subs: readonly SubtitleDelivery[], streamId: number | null): number {
  if (streamId == null) return -1;
  return subs.filter((s) => s.vttUrl === null).findIndex((s) => s.streamId === streamId);
}
