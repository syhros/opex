/**
 * Path parser for the usual "Title (Year)" / "Show/Season 1" library layouts and scene-named releases.
 *
 * Pure functions only: no filesystem access. Paths are given relative to the
 * library root with either separator.
 */
import path from 'node:path';
import { normalizeLang } from '@opex/shared';

export const VIDEO_EXTENSIONS = new Set([
  '.mkv', '.mp4', '.m4v', '.avi', '.mov', '.ts', '.m2ts', '.mts', '.webm', '.wmv', '.mpg', '.mpeg', '.flv', '.ogv',
]);
/** Sidecar subtitle extension → ffprobe-style codec name. */
export const SUBTITLE_EXTENSIONS = new Map<string, string>([
  ['.srt', 'subrip'],
  ['.ass', 'ass'],
  ['.ssa', 'ssa'],
  ['.vtt', 'webvtt'],
]);

export function isVideoFile(name: string): boolean {
  return VIDEO_EXTENSIONS.has(path.extname(name).toLowerCase());
}
export function isSubtitleFile(name: string): boolean {
  return SUBTITLE_EXTENSIONS.has(path.extname(name).toLowerCase());
}

export interface IdHints {
  tmdbId?: number;
  imdbId?: string;
  tvdbId?: number;
}

export interface ParsedMovie extends IdHints {
  kind: 'movie';
  title: string;
  year: number | null;
  /** Stable identity used to re-attach replaced files ("movie:<title>:<year>"). */
  folderKey: string;
}

export interface ParsedEpisode extends IdHints {
  kind: 'episode';
  showTitle: string;
  showYear: number | null;
  season: number;
  episode: number;
  /** Last episode of a multi-episode file (S01E03-E04 → 4), else null. */
  episodeEnd: number | null;
  episodeTitle: string | null;
  /** Numbered from the start of the whole show ("Show - 112"), not within a season. */
  absolute?: boolean;
  /** Named the way anime releases are ("[Group] Show - 12 (1080p)"). */
  animeStyle?: boolean;
  /** Show identity ("show:<title>[:<year>]"). */
  folderKey: string;
  /** Relative folder of the show (first path segment) or null when the file sits at the root. */
  showFolder: string | null;
}

export interface ParsedOther {
  kind: 'extra' | 'ignored';
  reason: string;
}

export type ParseResult = ParsedMovie | ParsedEpisode | ParsedOther;

// ── Tokens ───────────────────────────────────────────────────────────────

const ID_RE = /[[{(]\s*(tmdb|tmdbid|imdb|imdbid|tvdb|tvdbid)\s*[-=:\s]\s*(tt\d+|\d+)\s*[\]})]/gi;

/** Release tokens that never belong to a title: cut the name here. */
const STRONG_TOKEN =
  /(?:^|[\s.\-_[(])(2160p|1080[pi]|720p|576p|480p|360p|4k|uhd|blu-?ray|bdrip|brrip|bdremux|remux|web-?dl|web-?rip|hdtv|dvdrip|hdrip|x26[45]|h\.?26[45]|hevc|xvid|divx|10bit|8bit|dts-hd|truehd|ddp?\+?5\.1|aac5\.1|hdr10\+?|dovi)(?=$|[\s.\-_\])])/i;
/** Weaker markers: only cut when they follow a year or a strong token. */
const WEAK_TOKEN =
  /(?:^|[\s.\-_[(])(repack|proper|internal|extended|unrated|remastered|imax|hybrid|multi|amzn|dsnp|nf|hmax|atvp|web|hdr|dv|ddp|dd|aac|ac3|eac3|dts|atmos|avc|av1)(?=$|[\s.\-_\])])/i;

/** An edition at the end of a title ("Ong Bak 2 Theatrical Cut 2008"): not part of the name TMDB knows. */
const EDITION_RE =
  /\s+(?:(?:the\s+)?(?:theatrical|director'?s|directors|extended|ultimate|final|special|collector'?s|international|uncut|unrated)\s+(?:cut|edition|version)|(?:\d+(?:st|nd|rd|th)\s+)?anniversary\s+edition|extended|unrated|uncut|remastered)$/i;
/** Plex-style edition tag in a name: "{edition-Director's Cut}". */
const EDITION_TAG_RE = /\{\s*edition-[^}]*\}/gi;

const EXTRA_DIR_RE =
  /^(?:extras?|featurettes?|behind[ ._-]?the[ ._-]?scenes|deleted[ ._-]?scenes|interviews?|scenes|shorts|trailers?|samples?|bonus(?:[ ._-]?features)?|special[ ._-]?features|other)$/i;
const EXTRA_FILE_RE =
  /(?:[-._ ](?:sample|trailer|featurette|behindthescenes|deleted|deletedscene|interview|scene|short|other|extra))$/i;
const IGNORED_DIR_RE = /^(?:\..*|@eadir|\$recycle\.bin|system volume information|lost\+found|#recycle|\.grab)$/i;

const SEASON_DIR_RE = /^(?:season|series|saison|staffel|temporada|stagione)[ ._-]*(\d{1,4})(?:\b|$)/i;
const SEASON_SHORT_RE = /^s(\d{1,3})$/i;
const SPECIALS_DIR_RE = /^(?:specials?|extras? season)$/i;

const SE_RE = /(^|[^a-z0-9])s(\d{1,3})[ ._]?e(\d{1,4})((?:[ ._]?-?[ ._]?e\d{1,4}|-\d{1,4}(?![\dpi]))*)/i;
const X_RE = /(^|[^a-z0-9])(\d{1,2})x(\d{2,3})((?:-(?:\d{1,2}x)?\d{2,3})*)(?![a-z0-9])/i;
const E_ONLY_RE = /(^|[^a-z0-9])(?:e|ep|episode)[ ._-]?(\d{1,3})(?![0-9])/i;
/** "Special 2", "SP02": a special, which TMDB keeps in season 0. */
const SPECIAL_RE = /(^|[^a-z0-9])(?:specials?|sp)[ ._-]?(\d{1,3})(?![0-9])/i;
/** "OVA 2", "OAD", "ONA1": anime extras, also season 0 (no number: the first). */
const OVA_RE = /(^|[^a-z0-9])(?:ova|oad|ona)(?:[ ._-]?(\d{1,3}))?(?![a-z0-9])/i;
/** Anime release numbering: "Show - 12", "Show - 112v2 (1080p)", "[Group] Show - 03 [ABCD1234]". */
const DASH_NUMBER_RE = /(\s)-\s(\d{1,4})(?:v\d)?(?=$|[\s.[(_])/;
/** A season named just before the dash: "Show S2 - 03", "Show Season 2 - 03", "Show 2nd Season - 03". */
const SEASON_WORDS_RE = /[\s._-](?:s(\d{1,2})|season[ ._]?(\d{1,2})|(\d{1,2})(?:st|nd|rd|th)[ ._]season)$/i;
/** A fansub group tag at the start of a name: "[SubsPlease] …". */
const GROUP_TAG_RE = /^\s*\[[^\]]{2,40}\]/;

const MAX_YEAR = new Date().getFullYear() + 2;
const plausibleYear = (y: number) => y >= 1888 && y <= MAX_YEAR;

// ── Helpers ──────────────────────────────────────────────────────────────

function toSegments(rel: string): string[] {
  return rel.split(/[\\/]+/).filter((s) => s && s !== '.');
}

/** Extract `{tmdb-123}`, `[tmdbid-123]`, `[imdbid-tt…]`, `{imdb-tt…}`, `{tvdb-…}` hints. */
export function parseIdHints(s: string): IdHints {
  const out: IdHints = {};
  for (const m of s.matchAll(ID_RE)) {
    const kind = m[1]!.toLowerCase();
    const val = m[2]!;
    if (kind.startsWith('tmdb') && /^\d+$/.test(val)) out.tmdbId ??= Number(val);
    else if (kind.startsWith('imdb') && /^tt\d+$/i.test(val)) out.imdbId ??= val.toLowerCase();
    else if (kind.startsWith('tvdb') && /^\d+$/.test(val)) out.tvdbId ??= Number(val);
  }
  return out;
}

/** Scene names use dots/underscores as spaces; tidy library names use real spaces. */
function normalizeSeparators(s: string): string {
  let out = s.replace(/_/g, ' ');
  const dots = (out.match(/\./g) ?? []).length;
  const spaces = (out.match(/ /g) ?? []).length;
  if (dots > 0 && dots > spaces) {
    // Keep dots in initialisms like "S.W.A.T." and "Mr." only when spaces dominate.
    out = out.replace(/\./g, ' ');
  }
  return out;
}

function cleanTitle(s: string): string {
  return s
    .replace(/\(\s*\)|\[\s*\]|\{\s*\}/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–:,.([{]+|[\s\-–:,([{]+$/g, '')
    .trim();
}

/** Lowercase identity key: diacritics stripped, punctuation removed, "&" → "and". */
export function normalizeTitleKey(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Sort title: strip a leading article. */
export function sortTitleOf(title: string): string {
  return title.replace(/^(the|a|an)\s+(?=\S)/i, '').trim() || title;
}

function firstTokenIndex(s: string, re: RegExp, from = 0): number {
  const m = re.exec(s.slice(from));
  if (!m) return -1;
  // Point at the token itself (skip the leading separator the regex consumed).
  return from + m.index + (m[0].length - m[1]!.length);
}

export interface NameParse extends IdHints {
  title: string;
  year: number | null;
}

/** Parse "Title (Year)" or a scene name "Title.Year.1080p.WEB-DL…" into title + year. */
export function parseName(raw: string): NameParse {
  const ids = parseIdHints(raw);
  let s = raw.replace(ID_RE, ' ').replace(EDITION_TAG_RE, ' ');

  // Library style: "Title (2010)".
  const paren = /^(.*?)[\s._-]*\((\d{4})\)/.exec(s);
  if (paren && paren[1]!.trim() && plausibleYear(Number(paren[2]))) {
    const title = stripEdition(cleanTitle(normalizeSeparators(paren[1]!.replace(/\[[^\]]*\]/g, ' '))));
    if (title) return { ...ids, title, year: Number(paren[2]) };
  }

  // Square-bracket tags ([YTS.MX], [EZTVx.to]) are noise, unless they hold a year.
  s = s.replace(/\[(\d{4})\]/g, ' $1 ').replace(/\[[^\]]*\]/g, ' ');
  s = normalizeSeparators(s).replace(/\s+/g, ' ').trim();

  const strongIdx = firstTokenIndex(s, STRONG_TOKEN);
  let year: number | null = null;
  let cut = -1;
  for (const m of s.matchAll(/(?:^|[\s(-])((?:18|19|20)\d{2})(?=$|[\s)-])/g)) {
    const y = Number(m[1]);
    const idx = m.index + m[0].indexOf(m[1]!);
    if (idx === 0 || !plausibleYear(y)) continue;
    if (strongIdx >= 0 && idx > strongIdx) break;
    year = y;
    cut = idx;
  }
  let title: string;
  if (cut > 0) {
    title = s.slice(0, cut);
  } else {
    let end = s.length;
    if (strongIdx > 0) end = strongIdx;
    const weakIdx = firstTokenIndex(s.slice(0, end), WEAK_TOKEN);
    if (strongIdx > 0 && weakIdx > 0) end = Math.min(end, weakIdx);
    title = s.slice(0, end);
  }
  title = stripEdition(cleanTitle(title));
  // A trailing release group without spaces ("Title-GRP") only survives when no year was found.
  if (!title) title = cleanTitle(s);
  return { ...ids, title, year };
}

function stripEdition(title: string): string {
  for (;;) {
    const m = EDITION_RE.exec(title);
    if (!m) return title;
    const rest = cleanTitle(title.slice(0, m.index));
    // "The Final Cut" is a title, not an edition of "The".
    if (!rest || /^the$/i.test(rest)) return title;
    title = rest;
  }
}

function mergeIds(target: IdHints, src: IdHints): void {
  target.tmdbId ??= src.tmdbId;
  target.imdbId ??= src.imdbId;
  target.tvdbId ??= src.tvdbId;
}

function stripIdHints<T extends IdHints>(o: T): IdHints {
  const out: IdHints = {};
  if (o.tmdbId !== undefined) out.tmdbId = o.tmdbId;
  if (o.imdbId !== undefined) out.imdbId = o.imdbId;
  if (o.tvdbId !== undefined) out.tvdbId = o.tvdbId;
  return out;
}

function isExtraFile(stem: string): boolean {
  // Anime discs: creditless openings and endings ("NCOP #01", "NCED 2").
  if (/^(?:nc(?:op|ed)|creditless[ ._-]?(?:op|ed|opening|ending))(?:[ ._#-]|\d|$)/i.test(stem)) return true;
  return EXTRA_FILE_RE.test(stem) || /^sample(?:[-._ ]|$)/i.test(stem) || /[-._ ]sample[-._ ]/i.test(stem);
}

function seasonFromDir(name: string): number | null {
  if (SPECIALS_DIR_RE.test(name)) return 0;
  const m = SEASON_DIR_RE.exec(name) ?? SEASON_SHORT_RE.exec(name);
  return m ? Number(m[1]) : null;
}

/** A season or episode marker inside a folder name: "S02", "S02E06", "Season 2", "2x06". */
const FOLDER_MARKER_RE =
  /(^|[\s._\-[(])(?:s(\d{1,3})(?:[ ._-]?e\d{1,4}(?:-?e?\d{1,4})*)?|(?:season|series|saison|staffel|temporada|stagione)[ ._-]*(\d{1,3})|(\d{1,2})x\d{2,3})(?=$|[\s._\-\])])/i;

/**
 * A show folder that carries a season or episode ("Scorpion S02", "Landman.S02E06.2160p…",
 * "S01 Sword Art Online") belongs to the show, not to a show of its own: return the show
 * part of the name and the season it names.
 */
export function splitShowFolder(name: string): { name: string; season: number | null } {
  const m = FOLDER_MARKER_RE.exec(name);
  if (!m) return { name, season: null };
  const season = Number(m[2] ?? m[3] ?? m[4]);
  const start = m.index + m[1]!.length;
  const before = name.slice(0, start);
  if (cleanTitle(normalizeSeparators(before.replace(ID_RE, ' ')))) return { name: before, season };
  // "Series 7: The Contenders" is a title; only "S01 Show" puts the marker first.
  if (m[2] === undefined) return { name, season: null };
  return { name: name.slice(m.index + m[0].length), season };
}

function rangeEnd(start: number, tail: string): number | null {
  const nums = [...tail.matchAll(/(\d{1,4})/g)].map((m) => Number(m[1]));
  const last = nums.at(-1);
  if (last === undefined || last <= start || last - start > 50) return null;
  return last;
}

interface EpisodeMatch {
  season: number | null;
  episode: number;
  episodeEnd: number | null;
  /** Index where the episode marker starts / ends in the stem. */
  start: number;
  end: number;
  /** "Show - 112" with no season anywhere: counted from the start of the show. */
  absolute?: boolean;
}

export function matchEpisode(stem: string, seasonHint: number | null): EpisodeMatch | null {
  const se = SE_RE.exec(stem);
  if (se) {
    const start = se.index + se[1]!.length;
    const ep = Number(se[3]);
    return { season: Number(se[2]), episode: ep, episodeEnd: rangeEnd(ep, se[4] ?? ''), start, end: se.index + se[0].length };
  }
  const x = X_RE.exec(stem);
  if (x) {
    const start = x.index + x[1]!.length;
    const ep = Number(x[3]);
    const tail = (x[4] ?? '').replace(/\d{1,2}x/g, '');
    return { season: Number(x[2]), episode: ep, episodeEnd: rangeEnd(ep, tail), start, end: x.index + x[0].length };
  }
  const sp = SPECIAL_RE.exec(stem);
  if (sp) {
    const start = sp.index + sp[1]!.length;
    return { season: 0, episode: Number(sp[2]), episodeEnd: null, start, end: sp.index + sp[0].length };
  }
  const ova = OVA_RE.exec(stem);
  if (ova && ova.index > 0) {
    const start = ova.index + ova[1]!.length;
    return { season: 0, episode: Number(ova[2] ?? 1), episodeEnd: null, start, end: ova.index + ova[0].length };
  }
  const e = E_ONLY_RE.exec(stem);
  if (e) {
    const start = e.index + e[1]!.length;
    return { season: seasonHint, episode: Number(e[2]), episodeEnd: null, start, end: e.index + e[0].length };
  }
  const dash = DASH_NUMBER_RE.exec(stem);
  if (dash && dash.index > 0) {
    const n = Number(dash[2]);
    // "Show - 2019": a year, not episode 2019.
    if (!(dash[2]!.length === 4 && plausibleYear(n))) {
      const words = SEASON_WORDS_RE.exec(stem.slice(0, dash.index));
      const named = words ? Number(words[1] ?? words[2] ?? words[3]) : null;
      const season = named ?? seasonHint;
      return { season, episode: n, episodeEnd: null, start: words ? words.index : dash.index, end: dash.index + dash[0].length, absolute: season === null };
    }
  }
  if (seasonHint !== null) {
    const lead = /^(\d{1,3})(?=$|[ ._-])/.exec(stem);
    if (lead) return { season: seasonHint, episode: Number(lead[1]), episodeEnd: null, start: 0, end: lead[0].length };
  }
  return null;
}

/** Named the way anime releases are: a "[Group]" tag first, or "Show - 12" with no season. */
export function looksLikeAnimeRelease(stem: string): boolean {
  if (GROUP_TAG_RE.test(stem)) return true;
  const ep = matchEpisode(stem, null);
  return !!ep?.absolute;
}

function episodeTitleFrom(rest: string): string | null {
  let s = rest.replace(/^[\s._-]+/, '');
  if (!s) return null;
  s = s.replace(/\[[^\]]*\]/g, ' ');
  s = normalizeSeparators(s);
  const paren = s.indexOf('(');
  if (paren >= 0) s = s.slice(0, paren);
  const strong = firstTokenIndex(s, STRONG_TOKEN);
  if (strong >= 0) s = s.slice(0, strong);
  const weak = firstTokenIndex(s, WEAK_TOKEN);
  if (weak >= 0 && strong >= 0) s = s.slice(0, weak);
  return cleanTitle(s) || null;
}

// ── Main entry ───────────────────────────────────────────────────────────

/**
 * Parse a media path relative to its library root.
 * `libraryType` decides whether we expect films or episodes.
 */
export function parseMediaPath(relPath: string, libraryType: 'movies' | 'shows'): ParseResult {
  const segments = toSegments(relPath);
  const file = segments.at(-1);
  if (!file) return { kind: 'ignored', reason: 'empty path' };
  const dirs = segments.slice(0, -1);
  if (dirs.some((d) => IGNORED_DIR_RE.test(d))) return { kind: 'ignored', reason: 'hidden or system folder' };
  if (!isVideoFile(file)) return { kind: 'ignored', reason: 'not a video file' };
  const stem = file.slice(0, file.length - path.extname(file).length);
  if (dirs.some((d) => EXTRA_DIR_RE.test(d))) return { kind: 'extra', reason: 'extras folder' };
  if (isExtraFile(stem)) return { kind: 'extra', reason: 'sample/trailer/extra file' };
  return libraryType === 'shows' ? parseEpisodePath(dirs, stem) : parseMoviePath(dirs, stem);
}

function parseMoviePath(dirs: string[], stem: string): ParseResult {
  // An episode in a films folder (a downloads folder shared with a TV library, say) is the
  // TV library's: matching it as a film only adds a wrong or unmatched title.
  if (SE_RE.test(stem) || X_RE.test(stem) || dirs.some((d) => seasonFromDir(d) !== null || splitShowFolder(d).season !== null)) return { kind: 'ignored', reason: 'TV episode' };
  const ids: IdHints = {};
  const fileP = parseName(stem);
  mergeIds(ids, fileP);
  const dirParses = dirs
    .slice()
    .reverse()
    .map((d) => parseName(d));
  for (const d of dirParses) mergeIds(ids, d);

  // Folder name wins when it carries a year (nearest two levels), then a dated filename.
  let chosen: NameParse | undefined = dirParses.slice(0, 2).find((d) => d.year !== null && d.title);
  if (!chosen && fileP.year !== null && fileP.title) chosen = fileP;
  if (!chosen && dirParses[0]?.title) chosen = dirParses[0];
  if (!chosen) chosen = fileP;
  if (!chosen.title) return { kind: 'ignored', reason: 'no title' };
  return {
    kind: 'movie',
    title: chosen.title,
    year: chosen.year,
    ...stripIdHints(ids),
    folderKey: `movie:${normalizeTitleKey(chosen.title)}:${chosen.year ?? ''}`,
  };
}

function parseEpisodePath(dirs: string[], stem: string): ParseResult {
  // Season folder anywhere below the show folder.
  let seasonHint: number | null = null;
  let showFolder: string | null = null;
  for (let i = 0; i < dirs.length; i++) {
    const s = seasonFromDir(dirs[i]!);
    if (s !== null) {
      seasonHint = s;
      if (i === 0) showFolder = null;
    } else {
      if (i === 0) showFolder = dirs[0]!;
      // "Show S02" / "Show.S02E06.1080p…" folders also say which season they hold.
      const named = splitShowFolder(dirs[i]!).season;
      if (named !== null && Number.isFinite(named)) seasonHint = named;
    }
  }
  const ep = matchEpisode(stem, seasonHint);
  if (!ep) return { kind: 'ignored', reason: 'no season/episode marker' };

  const ids: IdHints = {};
  mergeIds(ids, parseIdHints(stem));
  for (const d of dirs) mergeIds(ids, parseIdHints(d));

  let showTitle = '';
  let showYear: number | null = null;
  let folderYear: number | null = null;
  if (showFolder) {
    const sp = parseName(splitShowFolder(showFolder).name);
    showTitle = sp.title;
    folderYear = sp.year ?? parseName(showFolder).year;
    showYear = folderYear;
  }
  if (!showTitle) {
    const before = stem.slice(0, ep.start);
    const fp = parseName(before.replace(/[\s._-]+$/, '') || before);
    showTitle = fp.title;
    showYear = fp.year;
  }
  if (!showTitle) return { kind: 'ignored', reason: 'no show title' };
  if (showYear === null) {
    // "Breaking Bad (2008) S02E05…" in a year-less show folder: the filename year helps matching.
    const before = stem.slice(0, ep.start);
    showYear = parseName(before.replace(/[\s._-]+$/, '') || before).year;
  }
  const season = ep.season ?? seasonHint ?? 1;
  const animeStyle = GROUP_TAG_RE.test(stem) || !!ep.absolute;
  return {
    kind: 'episode',
    showTitle,
    showYear,
    season,
    episode: ep.episode,
    episodeEnd: ep.episodeEnd,
    episodeTitle: episodeTitleFrom(stem.slice(ep.end)),
    ...(ep.absolute ? { absolute: true } : {}),
    ...(animeStyle ? { animeStyle: true } : {}),
    ...stripIdHints(ids),
    folderKey: `show:${normalizeTitleKey(showTitle)}${folderYear ? `:${folderYear}` : ''}`,
    showFolder,
  };
}

// ── Sidecar subtitles ────────────────────────────────────────────────────

export interface SidecarInfo {
  path: string;
  codec: string;
  /** ISO 639-2/B code, or null when the name carries none. */
  language: string | null;
  forced: boolean;
  sdh: boolean;
  isDefault: boolean;
  title: string | null;
}

const LANGUAGE_NAMES: Record<string, string> = {
  english: 'eng', french: 'fre', francais: 'fre', german: 'ger', deutsch: 'ger', spanish: 'spa', espanol: 'spa',
  italian: 'ita', japanese: 'jpn', korean: 'kor', chinese: 'chi', portuguese: 'por', brazilian: 'por', russian: 'rus',
  dutch: 'dut', swedish: 'swe', norwegian: 'nor', danish: 'dan', finnish: 'fin', polish: 'pol', hindi: 'hin',
  arabic: 'ara', turkish: 'tur', greek: 'gre', hebrew: 'heb', czech: 'cze', hungarian: 'hun', romanian: 'rum',
  thai: 'tha', vietnamese: 'vie', indonesian: 'ind', ukrainian: 'ukr', croatian: 'hrv', serbian: 'srp',
  bulgarian: 'bul', icelandic: 'ice', malay: 'may', persian: 'per', catalan: 'cat', welsh: 'wel', irish: 'gle',
};
const ISO1 = new Set(
  'en fr de es it ja ko zh pt ru nl sv no nb nn da fi pl hi ar tr el he cs hu ro th vi id uk hr sr bg is ms fa ca cy ga sk sl et lv lt ta te bn ur tl'.split(
    ' ',
  ),
);
const ISO2 = new Set(
  'eng fre fra ger deu spa ita jpn kor chi zho por rus dut nld swe nor nob dan fin pol hin ara tur gre ell heb cze ces hun rum ron tha vie ind ukr hrv srp bul ice isl may msa per fas cat wel cym gle slo slk slv est lav lit tam tel ben urd tgl und'.split(
    ' ',
  ),
);

export function languageToken(t: string): string | null {
  const l = t.toLowerCase();
  if (LANGUAGE_NAMES[l]) return LANGUAGE_NAMES[l]!;
  const base = l.split(/[-_]/)[0]!;
  if (ISO1.has(base) || ISO2.has(base)) return normalizeLang(l);
  return null;
}

/**
 * Match a subtitle file against its video: `Name.srt`, `Name.en.srt`, `Name.en.forced.srt`,
 * `Name.en.sdh.srt` (`.cc`, `.hi`), `Name.eng.srt`, `Name.English.srt`…
 *
 * Also, read loosely (any name, the last language word in it): a file in `Subs/<video name>/`
 * (RARBG's TV releases), and, when `alone` (the only video in its folder), any subtitle file
 * beside it or in its Subs folder (`Subs/English.srt`, `Subs/2_English.srt`).
 */
export function matchSidecar(videoFile: string, subFile: string, opts: { alone?: boolean } = {}): SidecarInfo | null {
  const vName = path.basename(videoFile);
  const vStem = vName.slice(0, vName.length - path.extname(vName).length).toLowerCase();
  const sName = path.basename(subFile);
  const ext = path.extname(sName).toLowerCase();
  const codec = SUBTITLE_EXTENSIONS.get(ext);
  if (!codec) return null;
  const sStem = sName.slice(0, sName.length - ext.length);
  let tokens: string[];
  if (sStem.toLowerCase() === vStem) tokens = [];
  else if (sStem.toLowerCase().startsWith(`${vStem}.`)) tokens = sStem.slice(vStem.length + 1).split('.').filter(Boolean);
  else if (opts.alone || inOwnSubsFolder(subFile, vStem)) return looseSidecar(subFile, codec, sStem);
  else return null;
  const info: SidecarInfo = { path: subFile, codec, language: null, forced: false, sdh: false, isDefault: false, title: null };
  const extra: string[] = [];
  for (const t of tokens) {
    const l = t.toLowerCase();
    if (l === 'forced' || l === 'foreign') info.forced = true;
    else if (l === 'sdh' || l === 'cc' || l === 'hi' || l === 'hoh') info.sdh = true;
    else if (l === 'default') info.isDefault = true;
    else {
      const lang = info.language === null ? languageToken(t) : null;
      if (lang) info.language = lang;
      else extra.push(t);
    }
  }
  if (extra.length) info.title = extra.join(' ');
  return info;
}

/** Folders of subtitle files next to a video: `Subs/`, `Subtitles/`. */
export const SUBS_DIR = /^(subs?|subtitles?)$/i;

/** `…/Subs/<video name>/x.srt`: RARBG puts each episode's subtitles in a folder of its own. */
function inOwnSubsFolder(subFile: string, vStem: string): boolean {
  const dir = path.dirname(subFile);
  return path.basename(dir).toLowerCase() === vStem && SUBS_DIR.test(path.basename(path.dirname(dir)));
}

/** A sidecar whose name isn't the video's: `2_English`, `European.spa`, `Show - 1x07 - Title.WEB.en`. */
function looseSidecar(subFile: string, codec: string, stem: string): SidecarInfo {
  const info: SidecarInfo = { path: subFile, codec, language: null, forced: false, sdh: false, isDefault: false, title: null };
  const tokens = stem.split(/[._]/).filter(Boolean);
  // The last language word: "No.Time.To.Die.en" is English, not Norwegian.
  let langAt = -1;
  // "hi" is hearing impaired here (as in exact-name sidecars), not Hindi: "Movie.en.hi.srt".
  for (let i = tokens.length - 1; i >= 0 && langAt < 0; i--) if (tokens[i]!.toLowerCase() !== 'hi' && languageToken(tokens[i]!)) langAt = i;
  if (langAt >= 0) info.language = languageToken(tokens[langAt]!);
  const extra: string[] = [];
  tokens.forEach((t, i) => {
    const l = t.toLowerCase();
    if (l === 'forced' || l === 'foreign') info.forced = true;
    else if (l === 'sdh' || l === 'cc' || l === 'hi' || l === 'hoh') info.sdh = true;
    else if (i !== langAt && !/^\d+$/.test(t) && !languageToken(t)) extra.push(t);
  });
  // A word or two ("European") says something; a whole release name doesn't.
  if (extra.length && extra.length <= 2) info.title = extra.join(' ');
  return info;
}
