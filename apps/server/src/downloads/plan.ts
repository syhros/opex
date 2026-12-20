/**
 * Where a torrent's files go in the library and what they are called, in the shape the
 * scanner, TMDB matching and OpenSubtitles like best:
 *
 *   Films/Title (Year) {tmdb-123}/Title (Year).mkv  (+ Title (Year).eng.srt)
 *   TV/Show (Year) {tmdb-456}/Season 02/Show - S02E05.mkv
 *
 * A show already in the library keeps its own folder. Samples, extras and everything that
 * isn't a video or its subtitles are skipped (never downloaded).
 */
import path from 'node:path';
import { SUBTITLE_EXTENSIONS, isVideoFile, languageToken, parseMediaPath } from '../library/parser';
import { parseScope } from './release';

export interface PlanInput {
  kind: 'movie' | 'show';
  title: string;
  year: number | null;
  tmdbId: number;
  season: number | null;
  episode: number | null;
  releaseTitle: string;
}

export interface PlanFile {
  index: number;
  name: string;
  size: number;
}

export interface PlannedEntry {
  index: number;
  original: string;
  /** Path relative to the title's folder. */
  renamed: string;
  size: number;
  season: number | null;
  episode: number | null;
  sidecar?: boolean;
}

export interface Plan {
  /** Folder name for a new title (films, or a show that isn't in the library yet). */
  folderName: string;
  keep: PlannedEntry[];
  /** Torrent file indexes not to download. */
  skip: number[];
}

/** Characters Windows (and Samba shares) can't hold in a file name. */
export function safeName(s: string): string {
  return (
    Array.from(s, (c) => (c.charCodeAt(0) < 32 ? ' ' : c))
      .join('')
      .replace(/[<>:"/\\|?*]/g, (c) => (c === ':' ? ' -' : ' '))
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[. ]+$/, '') || 'Untitled'
  );
}

const pad = (n: number) => String(n).padStart(2, '0');
const MIN_VIDEO_BYTES = 40 * 1024 * 1024;

export function titleBase(input: Pick<PlanInput, 'title' | 'year'>): string {
  const t = safeName(input.title);
  return input.year ? `${t} (${input.year})` : t;
}

export function folderNameFor(input: Pick<PlanInput, 'title' | 'year' | 'tmdbId'>): string {
  return `${titleBase(input)} {tmdb-${input.tmdbId}}`;
}

function stemOf(p: string): string {
  const b = path.posix.basename(p);
  const ext = path.posix.extname(b);
  return b.slice(0, b.length - ext.length);
}

function subtitleTags(name: string): string {
  const tokens = stemOf(name)
    .split(/[\s._\-[\]()]+/)
    .filter(Boolean);
  let lang: string | null = null;
  // The language is usually the last recognisable token ("Movie.2019.English.srt", "2_Eng.srt").
  // "hi" is hearing impaired ("Movie.en.hi.srt"), as the library scanner reads it, not Hindi.
  for (let i = tokens.length - 1; i >= 0 && !lang; i--) lang = tokens[i]!.toLowerCase() === 'hi' ? null : languageToken(tokens[i]!);
  const lower = name.toLowerCase();
  const forced = /(^|[^a-z])forced([^a-z]|$)/.test(lower);
  const sdh = /(^|[^a-z])(sdh|hi|cc)([^a-z]|$)/.test(lower);
  return [lang ?? 'und', forced ? 'forced' : null, sdh ? 'sdh' : null].filter(Boolean).join('.');
}

export function planTorrent(input: PlanInput, files: PlanFile[]): Plan {
  const scope = parseScope(input.releaseTitle);
  const videos = files.filter(
    (f) =>
      isVideoFile(f.name) &&
      parseMediaPath(f.name, input.kind === 'movie' ? 'movies' : 'shows').kind !== 'extra',
  );
  // Tiny videos next to big ones are samples / promos whatever their name.
  const biggest = Math.max(0, ...videos.map((f) => f.size));
  const main = videos.filter((f) => f.size >= MIN_VIDEO_BYTES || f.size >= biggest * 0.5);

  const base = titleBase(input);
  const keep: PlannedEntry[] = [];

  if (input.kind === 'movie') {
    const sorted = main
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    // One film per torrent; several big videos are CD1 / CD2 parts.
    sorted.forEach((f, i) => {
      const ext = path.posix.extname(f.name).toLowerCase();
      const part = sorted.length > 1 ? ` - part${i + 1}` : '';
      keep.push({
        index: f.index,
        original: f.name,
        renamed: `${base}${part}${ext}`,
        size: f.size,
        season: null,
        episode: null,
      });
    });
  } else {
    const showTitle = safeName(input.title);
    const taken = new Set<string>();
    for (const f of main
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
      const ext = path.posix.extname(f.name).toLowerCase();
      const parsed = parseMediaPath(f.name, 'shows');
      let season: number | null = null;
      let episode: number | null = null;
      let end: number | null = null;
      if (parsed.kind === 'episode') {
        season = parsed.season;
        episode = parsed.episode;
        end = parsed.episodeEnd;
      } else if (main.length === 1 && scope.episode !== null) {
        season = scope.seasons[0] ?? input.season;
        episode = scope.episode;
      }
      if (season === null && input.season !== null) season = input.season;
      if (season === null && scope.seasons.length === 1) season = scope.seasons[0]!;
      let renamed: string;
      if (season !== null && episode !== null) {
        const ep = `S${pad(season)}E${pad(episode)}${end ? `-E${pad(end)}` : ''}`;
        renamed = `Season ${pad(season)}/${showTitle} - ${ep}${ext}`;
      } else {
        // Can't tell which episode: keep its own name inside the season (or show) folder.
        const own = safeName(path.posix.basename(f.name));
        renamed = season !== null ? `Season ${pad(season)}/${own}` : own;
      }
      if (taken.has(renamed.toLowerCase())) continue;
      taken.add(renamed.toLowerCase());
      keep.push({ index: f.index, original: f.name, renamed, size: f.size, season, episode });
    }
  }

  // Subtitle files travel with the video they belong to.
  const subs = files.filter((f) =>
    SUBTITLE_EXTENSIONS.has(path.posix.extname(f.name).toLowerCase()),
  );
  const used = new Set<string>();
  for (const s of subs) {
    const owner = ownerOf(s, keep);
    if (!owner) continue;
    const ext = path.posix.extname(s.name).toLowerCase();
    const ownerStem = owner.renamed.slice(
      0,
      owner.renamed.length - path.posix.extname(owner.renamed).length,
    );
    let name = `${ownerStem}.${subtitleTags(s.name)}`;
    for (let n = 2; used.has(`${name}${ext}`.toLowerCase()); n++)
      name = `${ownerStem}.${subtitleTags(s.name)}.${n}`;
    used.add(`${name}${ext}`.toLowerCase());
    keep.push({
      index: s.index,
      original: s.name,
      renamed: `${name}${ext}`,
      size: s.size,
      season: owner.season,
      episode: owner.episode,
      sidecar: true,
    });
  }

  const kept = new Set(keep.map((k) => k.index));
  return {
    folderName: folderNameFor(input),
    keep,
    skip: files.filter((f) => !kept.has(f.index)).map((f) => f.index),
  };
}

function ownerOf(sub: PlanFile, videos: PlannedEntry[]): PlannedEntry | null {
  const vids = videos.filter((v) => !v.sidecar);
  if (!vids.length) return null;
  if (vids.length === 1) return vids[0]!;
  const subLower = sub.name.toLowerCase();
  // Same stem, or the same SxxEyy marker, or a "Subs/<video stem>/" folder.
  for (const v of vids) {
    const vs = stemOf(v.original).toLowerCase();
    if (subLower.includes(vs)) return v;
  }
  for (const v of vids) {
    if (v.season === null || v.episode === null) continue;
    const marker = new RegExp(`s0*${v.season}[ ._-]?e0*${v.episode}(?!\\d)`, 'i');
    if (marker.test(sub.name)) return v;
  }
  return null;
}
