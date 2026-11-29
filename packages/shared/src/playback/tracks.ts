/** Pure default-track selection from user preferences. */
import { normalizeLang, type ProbedStream } from '../media';
import type { SubtitleMode } from '../prefs';

export function chooseAudioTrack(streams: ProbedStream[], preferredLang: string): ProbedStream | null {
  const audio = streams.filter((s) => s.type === 'audio' && !s.external);
  if (audio.length === 0) return null;
  const want = normalizeLang(preferredLang);
  const inLang = audio.filter((s) => normalizeLang(s.language) === want);
  if (inLang.length > 0) {
    // Prefer default within language, then most channels (commentary tracks are usually stereo).
    const notCommentary = inLang.filter((s) => !/comment/i.test(s.title ?? ''));
    const pool = notCommentary.length > 0 ? notCommentary : inLang;
    return pool.find((s) => s.isDefault) ?? [...pool].sort((a, b) => (b.channels ?? 0) - (a.channels ?? 0))[0]!;
  }
  return audio.find((s) => s.isDefault) ?? audio[0]!;
}

/**
 * Subtitle default:
 * - off: none
 * - forced: a forced track in the subtitle language when the audio is in the user's language
 *           (forced = foreign-language dialogue only); if audio is foreign, a full track.
 * - always: a full (non-forced, prefer non-SDH) track in the subtitle language.
 */
export function chooseSubtitleTrack(
  streams: ProbedStream[],
  audio: ProbedStream | null,
  mode: SubtitleMode,
  subtitleLang: string,
  audioLang: string,
): ProbedStream | null {
  if (mode === 'off') return null;
  const subs = streams.filter((s) => s.type === 'subtitle');
  const want = normalizeLang(subtitleLang);
  const inLang = subs.filter((s) => normalizeLang(s.language) === want);
  const forced = inLang.filter((s) => s.isForced);
  const full = inLang.filter((s) => !s.isForced);
  const fullPreferred = full.find((s) => !s.isSdh && s.isDefault) ?? full.find((s) => !s.isSdh) ?? full[0] ?? null;

  if (mode === 'always') return fullPreferred ?? forced[0] ?? null;

  // forced mode
  const audioMatchesUser = audio ? normalizeLang(audio.language) === normalizeLang(audioLang) || normalizeLang(audio.language) === 'und' : true;
  if (audioMatchesUser) return forced[0] ?? null;
  return fullPreferred ?? forced[0] ?? null;
}
