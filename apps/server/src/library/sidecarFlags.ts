/**
 * What a subtitle file's name doesn't say, read from its lines. Releases that number their files
 * (RARBG's `Subs/2_English.srt`, `3_English.srt`) give two or three English files with nothing to
 * tell them apart, yet one is often for the deaf (sound described: "[door slams]") and one only
 * covers foreign-language lines (forced). Within one language, the file with far fewer lines than
 * the fullest is forced, and one with clearly more described sound than the rest is SDH. A file's
 * own name wins, but for one case: a file named forced that holds the full set of lines while its
 * sibling holds a fraction (every forced file in FTWD S07's RARBG release: 751 lines in
 * `.forced.eng.srt`, 1 in `.eng.srt`). A language with a single file is left alone.
 */
import fs from 'node:fs';
import type { SidecarInfo } from './parser';
import { decodeSubtitle } from './subtitleCharset';

interface Counts {
  cues: number;
  /** Share of cues with described sound: [door slams], (LAUGHS), or a SPEAKER: label. */
  sound: number;
}

// Not ♪: ordinary subtitles mark sung lines too.
const SOUND = /\[[^\]]{2,}\]|\([A-Z][A-Za-z ]{2,}\)|^(?:<i>)?-?\s*[A-Z][A-Z ]{2,}:/m;
/** Below this share of the fullest file's lines, a file is forced. */
const FORCED_SHARE = 0.25;
/** SDH: at least this share of cues describe sound, and twice the least in the language. */
const SDH_MIN = 0.08;

// Scans run often: a file is read again only when it changes.
const cache = new Map<string, Counts | null>();

export function countCues(text: string): Counts {
  const cues = text.split(/\r?\n\s*\r?\n/).filter((c) => c.includes('-->'));
  const sound = cues.filter((c) => {
    const lines = c.split(/\r?\n/);
    const at = lines.findIndex((l) => l.includes('-->'));
    return SOUND.test(lines.slice(at + 1).join('\n'));
  }).length;
  return { cues: cues.length, sound: cues.length ? sound / cues.length : 0 };
}

function counts(s: SidecarInfo): Counts | null {
  if (s.codec !== 'subrip' && s.codec !== 'webvtt') return null;
  let st: fs.Stats;
  try {
    st = fs.statSync(s.path);
  } catch {
    return null;
  }
  if (st.size > 5 * 1024 * 1024) return null;
  const key = `${s.path}|${st.size}|${st.mtimeMs}`;
  if (!cache.has(key)) {
    try {
      const buf = fs.readFileSync(s.path);
      cache.set(key, countCues(decodeSubtitle(buf, s.language)));
    } catch {
      cache.set(key, null);
    }
  }
  return cache.get(key)!;
}

/** Sidecars with forced and SDH worked out from their lines where the name doesn't say. */
export function withContentFlags(subs: SidecarInfo[], read: (s: SidecarInfo) => Counts | null = counts): SidecarInfo[] {
  const byLang = new Map<string, SidecarInfo[]>();
  for (const s of subs) if (s.language) (byLang.get(s.language) ?? byLang.set(s.language, []).get(s.language)!).push(s);
  const flags = new Map<SidecarInfo, Partial<SidecarInfo>>();
  for (const group of byLang.values()) {
    if (group.length < 2) continue;
    const seen = group.map((s) => ({ s, c: read(s) })).filter((x): x is { s: SidecarInfo; c: Counts } => !!x.c && x.c.cues > 0);
    if (seen.length < 2) continue;
    const most = Math.max(...seen.map((x) => x.c.cues));
    const full = seen.filter((x) => x.c.cues >= most * FORCED_SHARE);
    const least = Math.min(...full.map((x) => x.c.sound));
    const hasSmall = seen.some((x) => x.c.cues < most * FORCED_SHARE);
    for (const { s, c } of seen) {
      if (s.forced && c.cues === most && hasSmall) {
        flags.set(s, { forced: false });
        continue;
      }
      if (s.forced || s.sdh) continue;
      if (c.cues < most * FORCED_SHARE) flags.set(s, { forced: true });
      else if (full.length >= 2 && c.sound >= SDH_MIN && c.sound >= 2 * least) flags.set(s, { sdh: true });
    }
  }
  return subs.map((s) => (flags.has(s) ? { ...s, ...flags.get(s) } : s));
}
