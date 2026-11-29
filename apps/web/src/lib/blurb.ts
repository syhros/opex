/**
 * Short hero copy: never cut a sentence in half. Candidates, best first: the whole overview,
 * then shorter runs of its leading sentences, then the tagline. The caller keeps the first
 * one that fits the space (and clamps the last resort).
 */
export function splitSentences(text: string): string[] {
  // A sentence ends at . ! ? or … followed by space and an uppercase letter, digit or quote.
  // Initials and abbreviations ("Katherine G. Johnson", "Dr. Strange") are not ends: the word
  // before the full stop is a single letter or a known title.
  const out: string[] = [];
  let start = 0;
  const re = /([.!?…]+["'”’)]?)\s+(?=["'“‘(]?[A-Z0-9])/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const end = m.index + m[1]!.length;
    const before = text.slice(start, m.index);
    const lastWord = /(\S+)$/.exec(before)?.[1] ?? '';
    if (m[1] === '.' && (/^[A-Z]$/.test(lastWord) || ABBREVIATIONS.has(lastWord.toLowerCase()))) continue;
    out.push(text.slice(start, end).trim());
    start = re.lastIndex;
  }
  const rest = text.slice(start).trim();
  if (rest) out.push(rest);
  return out;
}

const ABBREVIATIONS = new Set(['mr', 'mrs', 'ms', 'dr', 'st', 'jr', 'sr', 'vs', 'mt', 'lt', 'col', 'gen', 'sgt', 'capt', 'prof', 'u.s', 'no']);

export function blurbCandidates(overview: string | null | undefined, tagline: string | null | undefined): string[] {
  const out: string[] = [];
  const text = overview?.trim();
  if (text) {
    const s = splitSentences(text);
    for (let n = s.length; n >= 1; n--) out.push(s.slice(0, n).join(' '));
  }
  const tag = tagline?.trim();
  if (tag && !out.includes(tag)) out.push(tag);
  return out;
}
