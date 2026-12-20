import fs from 'node:fs';
import { decodeSubtitle } from './subtitleCharset';

/**
 * Guess the language of a text subtitle whose file name doesn't say ("Movie.srt"). Without one,
 * "always show English subtitles" skips the only subtitle a film has. Reads the dialogue, not the
 * timing: scripts first (Japanese, Korean, Cyrillic…), then common short words for Latin-script
 * languages. Returns an ISO 639-2/B code, or null when it can't tell.
 */
export const STOPWORDS: Record<string, string[]> = {
  eng: ['the', 'you', 'and', 'to', 'is', 'it', 'that', 'what', 'of', 'this', 'in', 'me', 'have', 'are', 'was', 'don\'t', 'i\'m', 'we', 'my', 'your', 'he', 'not', 'just', 'with', 'for', 'know', 'can'],
  spa: ['que', 'de', 'no', 'la', 'el', 'es', 'y', 'en', 'lo', 'un', 'por', 'qué', 'me', 'una', 'te', 'los', 'se', 'con', 'para', 'está', 'mi', 'pero', 'eso', 'las', 'del', 'sí', 'bien'],
  fre: ['de', 'je', 'est', 'pas', 'le', 'vous', 'la', 'tu', 'que', 'un', 'il', 'et', 'à', 'ne', 'les', 'ce', 'en', 'on', 'ça', 'une', 'pour', 'qui', 'moi', 'nous', 'mais', 'c\'est', 'suis'],
  ger: ['ich', 'sie', 'das', 'ist', 'du', 'nicht', 'die', 'es', 'und', 'der', 'wir', 'was', 'zu', 'ein', 'er', 'in', 'mir', 'mit', 'ja', 'wie', 'den', 'auf', 'mich', 'dass', 'so', 'hier', 'eine'],
  ita: ['non', 'che', 'di', 'e', 'la', 'il', 'un', 'è', 'per', 'mi', 'una', 'ti', 'sono', 'ho', 'lo', 'ma', 'cosa', 'si', 'questo', 'bene', 'come', 'io', 'con', 'mio', 'tu', 'hai', 'del'],
  por: ['que', 'não', 'de', 'o', 'é', 'a', 'e', 'você', 'um', 'eu', 'para', 'se', 'uma', 'me', 'com', 'isso', 'em', 'do', 'está', 'os', 'mas', 'meu', 'por', 'da', 'vou', 'bem', 'tem'],
  dut: ['de', 'het', 'ik', 'je', 'is', 'niet', 'een', 'dat', 'en', 'wat', 'van', 'we', 'in', 'ze', 'hij', 'op', 'te', 'zijn', 'maar', 'met', 'die', 'er', 'voor', 'hier', 'jij', 'ben', 'dit'],
  swe: ['jag', 'det', 'är', 'du', 'inte', 'att', 'en', 'och', 'har', 'vi', 'på', 'som', 'för', 'med', 'han', 'vad', 'den', 'kan', 'mig', 'så', 'till', 'ett', 'här', 'om', 'var', 'ska', 'hon'],
};

const SCRIPTS: [RegExp, string][] = [
  [/[\u3040-\u30ff]/g, 'jpn'], // kana: Japanese even when mixed with kanji
  [/[\uac00-\ud7af]/g, 'kor'],
  [/[\u4e00-\u9fff]/g, 'chi'],
  [/[\u0400-\u04ff]/g, 'rus'],
  [/[\u0600-\u06ff]/g, 'ara'],
  [/[\u0590-\u05ff]/g, 'heb'],
  [/[\u0370-\u03ff]/g, 'gre'],
  [/[\u0e00-\u0e7f]/g, 'tha'],
];

/** Dialogue only: drop cue numbers, timings, WEBVTT/ASS headers and tags. */
export function dialogueText(raw: string): string {
  const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/);
  const out: string[] = [];
  for (const l of lines) {
    const t = l.trim();
    if (!t || /^\d+$/.test(t) || /-->/.test(t) || /^(WEBVTT|NOTE|STYLE|Style:|Format:|\[|;|Title:|ScriptType:|PlayRes|WrapStyle|ScaledBorder|Collisions|Timer:)/i.test(t)) continue;
    // ASS dialogue: the text is the 10th field.
    const ass = /^Dialogue:/i.test(t) ? t.split(',').slice(9).join(',') : t;
    out.push(ass.replace(/\{[^}]*\}|<[^>]*>|\\N/g, ' '));
  }
  return out.join('\n');
}

export function guessLanguage(raw: string): string | null {
  const text = dialogueText(raw);
  const letters = (text.match(/\p{L}/gu) ?? []).length;
  if (letters < 200) return null;
  for (const [re, lang] of SCRIPTS) {
    if ((text.match(re) ?? []).length / letters > 0.3) return lang;
  }
  const words = (text.toLowerCase().match(/[\p{L}']+/gu) ?? []);
  if (words.length < 60) return null;
  const counts = new Map<string, number>();
  for (const w of words) counts.set(w, (counts.get(w) ?? 0) + 1);
  const scores = Object.entries(STOPWORDS)
    .map(([lang, list]) => [lang, list.reduce((n, w) => n + (counts.get(w) ?? 0), 0) / words.length] as const)
    .sort((a, b) => b[1] - a[1]);
  const [best, second] = scores;
  // Clear winner only. Real dialogue scores 0.22–0.35 for its own language and under 0.13 for
  // others (Spanish vs Portuguese, the closest pair, came out 0.34 vs 0.12).
  if (!best || best[1] < 0.15 || (second && best[1] < second[1] * 2)) return null;
  return best[0];
}

const TEXT_CODECS = new Set(['subrip', 'webvtt', 'ass', 'ssa']);

/** Reads the start of a text sidecar (64 kB by default) and guesses its language; null for image subtitles or on any error. */
export function guessSidecarLanguage(file: string, codec: string, bytes = 64 * 1024): string | null {
  if (!TEXT_CODECS.has(codec)) return null;
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(bytes);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    let raw = decodeSubtitle(buf.subarray(0, n), null);
    // UTF-16 subtitles (some Windows tools write them): every other byte is zero.
    if (n > 2 && ((buf[0] === 0xff && buf[1] === 0xfe) || buf.subarray(0, Math.min(n, 200)).filter((b) => b === 0).length > 40)) {
      raw = buf.subarray(0, n - (n % 2)).toString('utf16le');
    }
    return guessLanguage(raw);
  } catch {
    return null;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

/**
 * A sidecar's language: its name's tag, checked against its text. With no tag, the text decides.
 * A tag in a language the guess knows is overruled only when the text clearly says another (a
 * Spanish file named `.en.srt`); tags in other languages are trusted (the guess has no Norwegian,
 * so it would read Norwegian as Swedish). Scans run often: a file is read again only when it
 * changes, and a tagged one only in part (16 kB).
 */
export function sidecarLanguage(file: string, codec: string, tagged: string | null): string | null {
  if (tagged && !(tagged in STOPWORDS)) return tagged;
  let key: string;
  try {
    const st = fs.statSync(file);
    key = `${file}|${st.size}|${st.mtimeMs}|${tagged ?? ''}`;
  } catch {
    return tagged;
  }
  if (!guessed.has(key)) guessed.set(key, tagged ? guessSidecarLanguage(file, codec, 16 * 1024) : guessSidecarLanguage(file, codec));
  return guessed.get(key) ?? tagged;
}

const guessed = new Map<string, string | null>();
