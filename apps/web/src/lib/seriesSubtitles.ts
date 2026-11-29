import type { SeriesSubtitlePref, TrackOption } from '@opex/shared';

/** The series preference that reproduces a subtitle pick on every episode. */
export function seriesPrefFromPick(track: Pick<TrackOption, 'language' | 'isForced'> | null): SeriesSubtitlePref {
  if (!track) return { mode: 'off', language: null };
  return { mode: track.isForced ? 'forced' : 'always', language: track.language && track.language !== 'und' ? track.language : null };
}
