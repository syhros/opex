/**
 * Library scanner: walk the roots, parse paths, upsert `media_files` and the
 * movie / show → season → episode hierarchy, sync sidecar subtitles, flag
 * missing files and prune them after a grace period.
 *
 * Multi-episode files (S01E03-E04) are modelled as ONE range episode item
 * (episode_number = 3, episode_end = 4) holding the file, so the season listing
 * shows a single "E03–E04" entry with a combined title and one watch state.
 *
 * Item linkage is sticky: once a file is attached to an item it stays there
 * (manual matches and merges survive rescans). New files resolve to an existing
 * item by TMDB/IMDb hint, by a sibling file in the same folder, or by folder key,
 * so a replaced/upgraded file keeps the item's watch history.
 */
import fs from 'node:fs';
import path from 'node:path';
import { and, eq, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import type { Ctx } from '../context';
import { items, libraries, mediaFiles, mediaStreams, type Item, type Library, type MediaFile } from '../db/schema';
import { mergeItems } from '../metadata/matcher';
import { reindexItems } from '../services/search-index';
import {
  isSubtitleFile,
  isVideoFile,
  matchSidecar,
  SUBS_DIR,
  normalizeTitleKey,
  parseMediaPath,
  parseName,
  sortTitleOf,
  splitShowFolder,
  type ParsedEpisode,
  type ParsedMovie,
  type SidecarInfo,
} from './parser';
import { isWithin, relPath, safeRealpath } from './paths';
import { sidecarStreams } from './probe';
import { sidecarLanguage } from './subtitleLanguage';
import { withContentFlags } from './sidecarFlags';

export interface ScanProgress {
  seen: number;
  total: number | null;
  message: string;
}

export interface ScanReport {
  libraryId: number;
  mode: 'full' | 'incremental';
  filesTotal: number;
  added: number;
  changed: number;
  unchanged: number;
  skipped: number;
  missing: number;
  pruned: number;
  /** File ids queued for ffprobe. */
  probeFileIds: number[];
  /** Top-level item ids (movies/shows) needing a TMDB match. */
  matchItemIds: number[];
  /** Video files whose names couldn't be read as a film or episode (shown in Needs attention). */
  unparsed: { path: string; reason: string }[];
  rootsOk: boolean;
}

interface WalkedFile {
  path: string;
  root: string;
  subs: string[];
  /** The only video in its folder: every subtitle file there is its own. */
  alone: boolean;
}

/** Subtitle files in a Subs folder (and one level inside it). */
async function subtitleFilesIn(dir: string, depth: number): Promise<string[]> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const e of entries) {
    if (SKIP_NAMES.test(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isFile() && isSubtitleFile(e.name)) out.push(full);
    else if (e.isDirectory() && depth > 0) out.push(...(await subtitleFilesIn(full, depth - 1)));
  }
  return out;
}

const SKIP_NAMES = /^(?:\..*|@eadir|\$recycle\.bin|system volume information|#recycle|lost\+found)$/i;
const MAX_DEPTH = 12;
const iso = () => new Date().toISOString();
export const DEFAULT_MISSING_GRACE_DAYS = 7;
/** Parser reasons that mean "the name couldn't be read" (not extras, samples or system files). */
const UNPARSED_REASONS = new Set(['no season/episode marker', 'no show title', 'no title']);

/** Walk one library root. `unreadable` collects folders we couldn't list. */
async function walkRoot(root: string, signal: AbortSignal | undefined, unreadable: string[], promos: string[] = []): Promise<WalkedFile[] | null> {
  const out: WalkedFile[] = [];
  const realRoot = safeRealpath(root);
  const visited = new Set<string>();
  const stack: { dir: string; depth: number }[] = [{ dir: root, depth: 0 }];
  let first = true;
  while (stack.length) {
    if (signal?.aborted) throw new Error('scan aborted');
    const { dir, depth } = stack.pop()!;
    const real = safeRealpath(dir);
    if (visited.has(real)) continue;
    visited.add(real);
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      if (first) return null;
      unreadable.push(dir);
      continue;
    }
    first = false;
    const videos: string[] = [];
    const subs: string[] = [];
    for (const e of entries) {
      if (SKIP_NAMES.test(e.name)) continue;
      const full = path.join(dir, e.name);
      let isDir = e.isDirectory();
      let isFile = e.isFile();
      if (e.isSymbolicLink()) {
        // Only follow links that stay inside the library root (no path escapes).
        const target = safeRealpath(full);
        if (!isWithin(realRoot, target)) continue;
        try {
          const st = await fs.promises.stat(full);
          isDir = st.isDirectory();
          isFile = st.isFile();
        } catch {
          continue;
        }
      }
      if (isDir && depth < MAX_DEPTH) stack.push({ dir: full, depth: depth + 1 });
      else if (isFile && isVideoFile(e.name)) videos.push(full);
      else if (isFile && isSubtitleFile(e.name)) subs.push(full);
      if (isDir && !e.isSymbolicLink() && SUBS_DIR.test(e.name)) subs.push(...(await subtitleFilesIn(full, 1)));
    }
    const kept = await dropPromos(videos);
    promos.push(...videos.filter((v) => !kept.includes(v)));
    for (const v of kept) out.push({ path: v, root, subs, alone: kept.length === 1 });
  }
  return out;
}

/** Names that say which film or episode a file is: a year, or an episode number. */
const NAMES_A_TITLE = /(?:^|[^0-9])(?:19|20)\d{2}(?:[^0-9]|$)|s\d{1,2}[ ._-]?e\d{1,3}|\d{1,2}x\d{2}/i;

/**
 * Release groups drop a short promo clip beside the film ("ETRG.mp4", "KINGDOM  RG.mkv", about
 * 20 seconds), and it became a second "version" of the film. Leave out a small video when the
 * same folder holds one at least 30 times its size and its name gives no year or episode
 * number. Files named "sample" are already left out by the parser.
 */
export async function dropPromos(videos: string[], statSize = async (p: string) => (await fs.promises.stat(p)).size): Promise<string[]> {
  if (videos.length < 2) return videos;
  const sizes = new Map<string, number>();
  for (const v of videos) sizes.set(v, await statSize(v).catch(() => -1));
  const biggest = Math.max(...sizes.values());
  return videos.filter((v) => {
    const size = sizes.get(v)!;
    const promo = size >= 0 && size < 64 * 1024 * 1024 && biggest >= 30 * size && !NAMES_A_TITLE.test(path.basename(v, path.extname(v)));
    return !promo;
  });
}

// ── Item resolution ──────────────────────────────────────────────────────

function filesInDir(ctx: Ctx, libraryId: number, dir: string): MediaFile[] {
  const prefix = dir.endsWith(path.sep) ? dir : dir + path.sep;
  return ctx.db
    .select()
    .from(mediaFiles)
    .where(and(eq(mediaFiles.libraryId, libraryId), isNotNull(mediaFiles.itemId), sql`substr(${mediaFiles.path}, 1, ${prefix.length}) = ${prefix}`))
    .limit(200)
    .all();
}

function findMovie(ctx: Ctx, lib: Library, root: string, file: string, p: ParsedMovie): Item | undefined {
  const base = and(eq(items.libraryId, lib.id), eq(items.kind, 'movie'));
  if (p.tmdbId) {
    const r = ctx.db.select().from(items).where(and(base, eq(items.tmdbId, p.tmdbId))).get();
    if (r) return r;
  }
  if (p.imdbId) {
    const r = ctx.db.select().from(items).where(and(base, eq(items.imdbId, p.imdbId))).get();
    if (r) return r;
  }
  const dir = path.dirname(file);
  // Another version in the same movie folder (not the library root itself).
  if (path.resolve(dir) !== path.resolve(root)) {
    const sib = filesInDir(ctx, lib.id, dir).find((f) => path.dirname(f.path) === dir && f.path !== file);
    if (sib?.itemId) {
      const r = ctx.db.select().from(items).where(and(base, eq(items.id, sib.itemId))).get();
      if (r) return r;
    }
  }
  return ctx.db.select().from(items).where(and(base, eq(items.folderKey, p.folderKey))).get();
}

function hintsFrom(p: { tmdbId?: number; imdbId?: string; tvdbId?: number }, title: string, year: number | null): Record<string, unknown> {
  const h: Record<string, unknown> = { title, year };
  if (p.tmdbId) h.tmdbId = p.tmdbId;
  if (p.imdbId) h.imdbId = p.imdbId;
  if (p.tvdbId) h.tvdbId = p.tvdbId;
  return h;
}

interface Resolved {
  itemId: number;
  rootId: number;
  /** True when a new item (movie/episode) was created → needs metadata. */
  created: boolean;
}

function resolveMovie(ctx: Ctx, lib: Library, root: string, file: string, p: ParsedMovie): Resolved {
  const found = findMovie(ctx, lib, root, file, p);
  if (found) return { itemId: found.id, rootId: found.id, created: false };
  const row = ctx.db
    .insert(items)
    .values({
      libraryId: lib.id,
      kind: 'movie',
      title: p.title,
      sortTitle: sortTitleOf(p.title),
      year: p.year,
      folderKey: p.folderKey,
      hints: hintsFrom(p, p.title, p.year),
      matchState: 'pending',
    })
    .returning({ id: items.id })
    .get();
  return { itemId: row.id, rootId: row.id, created: true };
}

function findShow(ctx: Ctx, lib: Library, root: string, p: ParsedEpisode): Item | undefined {
  const base = and(eq(items.libraryId, lib.id), eq(items.kind, 'show'));
  if (p.tmdbId) {
    const r = ctx.db.select().from(items).where(and(base, eq(items.tmdbId, p.tmdbId))).get();
    if (r) return r;
  }
  if (p.showFolder) {
    // Any already-linked episode under the same show folder decides (survives merges / manual matches).
    for (const f of filesInDir(ctx, lib.id, path.join(root, p.showFolder))) {
      const ep = ctx.db.select().from(items).where(eq(items.id, f.itemId!)).get();
      const showId = ep?.kind === 'episode' ? ep.showId : null;
      if (showId) {
        const r = ctx.db.select().from(items).where(and(base, eq(items.id, showId))).get();
        if (r) return r;
      }
    }
  }
  return ctx.db.select().from(items).where(and(base, eq(items.folderKey, p.folderKey))).get();
}

function resolveEpisode(ctx: Ctx, lib: Library, root: string, p: ParsedEpisode): Resolved {
  let show = findShow(ctx, lib, root, p);
  if (!show) {
    show = ctx.db
      .insert(items)
      .values({
        libraryId: lib.id,
        kind: 'show',
        title: p.showTitle,
        sortTitle: sortTitleOf(p.showTitle),
        year: p.showYear,
        folderKey: p.folderKey,
        hints: { ...hintsFrom(p, p.showTitle, p.showYear), ...(p.animeStyle ? { animeStyle: true } : {}) },
        matchState: 'pending',
      })
      .returning()
      .get();
  }
  if (p.animeStyle && !(show.hints as Record<string, unknown> | null)?.animeStyle) {
    // Tells the matcher it may look the show up as anime when TMDB can't find it.
    const hints = { ...((show.hints ?? {}) as Record<string, unknown>), animeStyle: true };
    ctx.db.update(items).set({ hints }).where(eq(items.id, show.id)).run();
    show = { ...show, hints };
  }
  let season = ctx.db
    .select()
    .from(items)
    .where(and(eq(items.showId, show.id), eq(items.kind, 'season'), eq(items.seasonNumber, p.season)))
    .get();
  if (!season) {
    const title = p.season === 0 ? 'Specials' : `Season ${p.season}`;
    season = ctx.db
      .insert(items)
      .values({
        libraryId: lib.id,
        kind: 'season',
        parentId: show.id,
        showId: show.id,
        seasonNumber: p.season,
        title,
        sortTitle: title,
        folderKey: `${p.folderKey}:s${p.season}`,
        matchState: 'pending',
      })
      .returning()
      .get();
  }
  const ep = ctx.db
    .select()
    .from(items)
    .where(
      and(
        eq(items.showId, show.id),
        eq(items.kind, 'episode'),
        eq(items.seasonNumber, p.season),
        sql`(${items.episodeNumber} = ${p.episode} OR (${items.episodeEnd} IS NOT NULL AND ${items.episodeNumber} <= ${p.episode} AND ${items.episodeEnd} >= ${p.episode}))`,
      ),
    )
    .orderBy(items.id)
    .get();
  if (ep) {
    if (p.episodeEnd && !ep.episodeEnd && ep.episodeNumber === p.episode) {
      ctx.db.update(items).set({ episodeEnd: p.episodeEnd, updatedAt: iso() }).where(eq(items.id, ep.id)).run();
    }
    return { itemId: ep.id, rootId: show.id, created: false };
  }
  const title = p.episodeTitle ?? `Episode ${p.episode}${p.episodeEnd ? `–${p.episodeEnd}` : ''}`;
  const row = ctx.db
    .insert(items)
    .values({
      libraryId: lib.id,
      kind: 'episode',
      parentId: season.id,
      showId: show.id,
      seasonNumber: p.season,
      episodeNumber: p.episode,
      episodeEnd: p.episodeEnd,
      title,
      sortTitle: title,
      folderKey: `${p.folderKey}:s${p.season}e${p.episode}`,
      hints: { title: p.episodeTitle, ...(p.absolute ? { absolute: true } : {}) },
      matchState: 'pending',
    })
    .returning({ id: items.id })
    .get();
  return { itemId: row.id, rootId: show.id, created: true };
}

/**
 * Earlier versions made a show of every season or release folder ("Scorpion S02",
 * "Landman.S02E06.2160p…"). Fold each into the show it belongs to, or rename it so it
 * matches on its own. Returns the shows that need matching.
 */
export function regroupShows(ctx: Ctx, libraryId: number): number[] {
  const toMatch: number[] = [];
  const shows = ctx.db.select().from(items).where(and(eq(items.libraryId, libraryId), eq(items.kind, 'show'))).all();
  for (const show of shows) {
    const hints = (show.hints ?? {}) as Record<string, unknown>;
    const original = typeof hints.title === 'string' && hints.title ? hints.title : show.title;
    const split = splitShowFolder(original);
    if (split.season === null) continue;
    const parsed = parseName(split.name);
    if (!parsed.title) continue;
    const year = parsed.year ?? (typeof hints.year === 'number' ? hints.year : null);
    const yearSuffix = /:\d{4}$/.exec(show.folderKey ?? '')?.[0] ?? '';
    const key = `show:${normalizeTitleKey(parsed.title)}${yearSuffix}`;
    const target = ctx.db
      .select()
      .from(items)
      .where(and(eq(items.libraryId, libraryId), eq(items.kind, 'show'), eq(items.folderKey, key), sql`${items.id} != ${show.id}`))
      .orderBy(items.id)
      .get();
    if (target) {
      ctx.log.info({ from: show.id, into: target.id, title: original }, 'folding season folder into its show');
      reindexItems(ctx, [...mergeItems(ctx, show.id, target.id), target.id]);
      if (target.matchState === 'pending') toMatch.push(target.id);
      continue;
    }
    const patch: Partial<Item> = { folderKey: key, hints: { ...hints, title: parsed.title, year }, updatedAt: iso() };
    if (!show.tmdbId) {
      Object.assign(patch, { title: parsed.title, sortTitle: sortTitleOf(parsed.title), year, matchState: 'pending' as const });
      toMatch.push(show.id);
    }
    ctx.db.update(items).set(patch).where(eq(items.id, show.id)).run();
  }
  return toMatch;
}

// ── Sidecars ─────────────────────────────────────────────────────────────

export function sidecarsFor(file: string, subs: string[], alone = false): SidecarInfo[] {
  const found = dropSameFiles(dropVttCopies(subs), file)
    .map((s) => matchSidecar(file, s, { alone }))
    .filter((s): s is SidecarInfo => s !== null)
    .map((s) => ({ ...s, language: sidecarLanguage(s.path, s.codec, s.language) }))
    .sort((a, b) => a.path.localeCompare(b.path));
  return withContentFlags(found);
}

/**
 * Some releases ship every subtitle twice, as `X.en.srt` and `X.en.vtt` with the same lines. Both
 * would show as tracks (and be checked twice): a `.vtt` with an `.srt` of the same name and about
 * the same size beside it is left out.
 */
/**
 * One track for a subtitle file kept twice: RARBG releases often have `Name.eng.srt` beside the
 * video and the same bytes (a hard link or copy) as `Subs/Name/4_English.srt`. The copy named
 * after the video is kept, since its name says the language and SDH.
 */
export function dropSameFiles(subs: string[], videoFile: string): string[] {
  const v = path.basename(videoFile, path.extname(videoFile)).toLowerCase();
  const named = (s: string) => path.basename(s).toLowerCase().startsWith(v);
  const ordered = [...subs].sort((a, b) => Number(named(b)) - Number(named(a)));
  const bySize = new Map<number, string[]>();
  const keep: string[] = [];
  for (const s of ordered) {
    let size: number;
    try {
      size = fs.statSync(s).size;
    } catch {
      keep.push(s);
      continue;
    }
    const same = bySize.get(size) ?? [];
    // Only a file not named for the video can be a copy (a hard link in a Subs folder): two
    // files someone named for it (.en.srt and .en.sdh.srt) both stay, whatever they hold.
    if (same.length && !named(s) && size <= 5 * 1024 * 1024) {
      const bytes = fs.readFileSync(s);
      if (same.some((o) => bytes.equals(fs.readFileSync(o)))) continue;
    }
    bySize.set(size, [...same, s]);
    keep.push(s);
  }
  return subs.filter((s) => keep.includes(s));
}

export function dropVttCopies(subs: string[]): string[] {
  const size = (p: string) => {
    try {
      return fs.statSync(p).size;
    } catch {
      return -1;
    }
  };
  const srt = new Map(subs.filter((s) => /\.srt$/i.test(s)).map((s) => [s.slice(0, -4).toLowerCase(), s]));
  return subs.filter((s) => {
    if (!/\.vtt$/i.test(s)) return true;
    const twin = srt.get(s.slice(0, -4).toLowerCase());
    if (!twin) return true;
    const a = size(s);
    const b = size(twin);
    return !(a > 0 && b > 0 && Math.abs(a - b) <= Math.max(a, b) * 0.05);
  });
}

/** Replace external subtitle streams when the sidecar set changed. Returns true if changed. */
export function syncSidecars(ctx: Ctx, fileId: number, sidecars: SidecarInfo[]): boolean {
  // Subtitles downloaded into the data folder (OpenSubtitles) aren't sidecars: leave them be.
  const downloads = path.join(ctx.config.dataDir, 'subtitles', 'downloads') + path.sep;
  const existing = ctx.db
    .select()
    .from(mediaStreams)
    .where(and(eq(mediaStreams.fileId, fileId), isNotNull(mediaStreams.externalPath)))
    .all()
    .filter((r) => !r.externalPath!.startsWith(downloads));
  const sig = (r: { externalPath: string | null; language: string | null; isForced: boolean; isSdh: boolean; codec: string }) =>
    `${r.externalPath}|${r.language}|${r.isForced}|${r.isSdh}|${r.codec}`;
  const rows = sidecarStreams(sidecars);
  const a = existing.map(sig).sort().join('\n');
  const b = rows.map(sig).sort().join('\n');
  if (a === b) return false;
  ctx.db.$client.transaction(() => {
    for (const r of existing) ctx.db.delete(mediaStreams).where(eq(mediaStreams.id, r.id)).run();
    for (const r of rows) ctx.db.insert(mediaStreams).values({ ...r, fileId }).run();
  })();
  return true;
}

// ── Prune ────────────────────────────────────────────────────────────────

/**
 * Delete files missing longer than the grace period (or, given `ids`, those missing files now),
 * then items left without files.
 */
export function pruneLibrary(ctx: Ctx, libraryId: number, graceDays: number, ids?: number[]): { files: number; items: number[] } {
  if (ids && !ids.length) return { files: 0, items: [] };
  const cutoff = new Date(Date.now() - graceDays * 86400_000).toISOString();
  const gone = ctx.db
    .delete(mediaFiles)
    .where(
      and(
        eq(mediaFiles.libraryId, libraryId),
        isNotNull(mediaFiles.missingSince),
        ids ? inArray(mediaFiles.id, ids) : lt(mediaFiles.missingSince, cutoff),
      ),
    )
    .returning({ id: mediaFiles.id })
    .all();
  if (!gone.length) return { files: 0, items: [] };
  return { files: gone.length, items: sweepEmpty(ctx, libraryId) };
}

/** Titles left with no file (and seasons and shows with nothing in them): deleted. Returns their ids. */
function sweepEmpty(ctx: Ctx, libraryId: number): number[] {
  const sqlite = ctx.db.$client;
  const deleted: number[] = [];
  const run = (q: string) => {
    const ids = (sqlite.prepare(q).all(libraryId) as { id: number }[]).map((r) => r.id);
    if (ids.length) {
      ctx.db.delete(items).where(inArray(items.id, ids)).run();
      deleted.push(...ids);
    }
  };
  sqlite.transaction(() => {
    run(
      `SELECT id FROM items WHERE library_id = ? AND kind IN ('movie','episode')
       AND id NOT IN (SELECT item_id FROM media_files WHERE item_id IS NOT NULL)`,
    );
    run(
      `SELECT id FROM items WHERE library_id = ? AND kind = 'season'
       AND id NOT IN (SELECT parent_id FROM items WHERE kind = 'episode' AND parent_id IS NOT NULL)`,
    );
    run(
      `SELECT id FROM items WHERE library_id = ? AND kind = 'show'
       AND id NOT IN (SELECT show_id FROM items WHERE kind = 'season' AND show_id IS NOT NULL)`,
    );
  })();
  return deleted;
}

// ── Scan ─────────────────────────────────────────────────────────────────

export async function scanLibrary(
  ctx: Ctx,
  libraryId: number,
  mode: 'full' | 'incremental',
  /**
   * `forgetMissing`: remove files that are gone now instead of after the grace period (Needs
   * attention's Retry). Only under folders that could be read, so an unplugged drive loses nothing.
   */
  opts: { signal?: AbortSignal; onProgress?: (p: ScanProgress) => void; forgetMissing?: boolean } = {},
): Promise<ScanReport> {
  const lib = ctx.db.select().from(libraries).where(eq(libraries.id, libraryId)).get();
  if (!lib) throw new Error(`library ${libraryId} not found`);
  const report: ScanReport = {
    libraryId,
    mode,
    filesTotal: 0,
    added: 0,
    changed: 0,
    unchanged: 0,
    skipped: 0,
    missing: 0,
    pruned: 0,
    probeFileIds: [],
    matchItemIds: [],
    unparsed: [],
    rootsOk: true,
  };
  const progress = opts.onProgress ?? (() => {});
  progress({ seen: 0, total: null, message: 'Listing files' });

  const unreadable: string[] = [];
  const promos: string[] = [];
  const okRoots: string[] = [];
  const walked: WalkedFile[] = [];
  for (const root of lib.paths) {
    const files = await walkRoot(path.resolve(root), opts.signal, unreadable, promos);
    if (!files) {
      report.rootsOk = false;
      ctx.log.warn({ libraryId, root }, 'library root unreadable; skipping missing-file detection for it');
      continue;
    }
    okRoots.push(path.resolve(root));
    walked.push(...files);
  }
  report.filesTotal = walked.length;

  const existing = new Map<string, MediaFile>();
  for (const f of ctx.db.select().from(mediaFiles).where(eq(mediaFiles.libraryId, libraryId)).all()) existing.set(f.path, f);
  const seen = new Set<number>();
  // On disk but not this library's any more (an episode a Films library used to take): removed now.
  const dropped: number[] = [];
  // Promo clips indexed before they were left out: removed, not flagged as missing.
  for (const p of promos) {
    const prev = existing.get(p);
    if (prev) dropped.push(prev.id);
  }
  // Folders a library of the other kind also covers (one downloads folder for films and TV):
  // a film there isn't a badly named episode, and the other way round.
  const others = ctx.db
    .select()
    .from(libraries)
    .all()
    .filter((l) => l.id !== libraryId);
  const otherRoots = others.filter((l) => l.type !== lib.type).flatMap((l) => l.paths.map((p) => path.resolve(p)));
  // Libraries sharing a folder with this one: a file this scan takes over leaves their title empty.
  const overlapping = others
    .filter((l) => l.paths.some((a) => lib.paths.some((b) => isWithin(a, b) || isWithin(b, a))))
    .map((l) => l.id);
  const matchRoots = new Set<number>();
  const touchedItems = new Set<number>();

  let i = 0;
  let lastReport = 0;
  for (const w of walked) {
    if (opts.signal?.aborted) throw new Error('scan aborted');
    i++;
    if (Date.now() - lastReport > 250 || i === walked.length) {
      lastReport = Date.now();
      progress({ seen: i, total: walked.length, message: path.basename(w.path) });
    }
    const parsed = parseMediaPath(relPath(w.root, w.path), lib.type);
    if (parsed.kind !== 'movie' && parsed.kind !== 'episode') {
      // A video that isn't an extra but whose name says nothing usable: worth telling about.
      if (
        parsed.kind === 'ignored' &&
        UNPARSED_REASONS.has(parsed.reason) &&
        report.unparsed.length < 500 &&
        !otherRoots.some((r) => isWithin(r, w.path))
      ) {
        report.unparsed.push({ path: w.path, reason: parsed.reason });
      }
      const prev = existing.get(w.path);
      if (prev) {
        seen.add(prev.id);
        dropped.push(prev.id);
      }
      report.skipped++;
      continue;
    }
    if ((lib.type === 'movies') !== (parsed.kind === 'movie')) {
      report.skipped++;
      continue;
    }
    // Downloads in progress: not added until their start and end are on disk, and not
    // re-probed on every write while they fill in (a scan after they finish catches up).
    if (ctx.downloads?.isHeld(w.path) || (ctx.downloads?.isPartial(w.path) && existing.has(w.path))) {
      const prev = existing.get(w.path);
      if (prev) seen.add(prev.id);
      report.skipped++;
      continue;
    }
    let st: fs.Stats;
    try {
      st = await fs.promises.stat(w.path);
    } catch {
      continue;
    }
    const size = st.size;
    const mtime = Math.floor(st.mtimeMs);
    const sidecars = sidecarsFor(w.path, w.subs, w.alone);
    const prev = existing.get(w.path);
    const media: ParsedMovie | ParsedEpisode = parsed;

    // Each file is its own small transaction so readers never see half an upsert.
    ctx.db.$client.transaction(() => {
      if (prev) {
        seen.add(prev.id);
        const unchanged = prev.size === size && prev.mtime === mtime;
        const patch: Partial<MediaFile> = {};
        if (prev.missingSince) patch.missingSince = null;
        let itemId = prev.itemId;
        if (itemId) {
          const still = ctx.db.select({ id: items.id }).from(items).where(eq(items.id, itemId)).get();
          if (!still) itemId = null;
        }
        if (!itemId) {
          const r = media.kind === 'movie' ? resolveMovie(ctx, lib, w.root, w.path, media) : resolveEpisode(ctx, lib, w.root, media);
          patch.itemId = r.itemId;
          matchRoots.add(r.rootId);
          touchedItems.add(r.itemId);
        }
        if (mode === 'full' || !unchanged) {
          patch.size = size;
          patch.mtime = mtime;
          patch.probeState = 'pending';
          patch.probeError = null;
          report.probeFileIds.push(prev.id);
          if (unchanged) report.unchanged++;
          else report.changed++;
        } else {
          report.unchanged++;
          if (prev.probeState === 'pending') report.probeFileIds.push(prev.id);
        }
        if (Object.keys(patch).length) ctx.db.update(mediaFiles).set(patch).where(eq(mediaFiles.id, prev.id)).run();
        if (prev.missingSince && prev.itemId) touchedItems.add(prev.itemId);
        syncSidecars(ctx, prev.id, sidecars);
        return;
      }
      const r = media.kind === 'movie' ? resolveMovie(ctx, lib, w.root, w.path, media) : resolveEpisode(ctx, lib, w.root, media);
      const row = ctx.db
        .insert(mediaFiles)
        .values({ itemId: r.itemId, libraryId, path: w.path, size, mtime, probeState: 'pending' })
        .onConflictDoUpdate({ target: mediaFiles.path, set: { itemId: r.itemId, libraryId, size, mtime, probeState: 'pending', missingSince: null } })
        .returning({ id: mediaFiles.id })
        .get();
      seen.add(row.id);
      report.added++;
      report.probeFileIds.push(row.id);
      touchedItems.add(r.itemId);
      matchRoots.add(r.rootId);
      syncSidecars(ctx, row.id, sidecars);
    })();
  }

  if (lib.type === 'shows') for (const id of regroupShows(ctx, libraryId)) matchRoots.add(id);

  // Items still waiting for a match (e.g. TMDB key added later, previous failure).
  const stuckShows = new Set<number>();
  if (mode === 'full') {
    const pending = ctx.db
      .select({ id: items.id })
      .from(items)
      .where(and(eq(items.libraryId, libraryId), inArray(items.kind, ['movie', 'show']), eq(items.matchState, 'pending')))
      .all();
    for (const p of pending) matchRoots.add(p.id);
    // Matched shows with episodes still unmatched: the nightly scan gives those another look.
    const stuck = ctx.db.$client
      .prepare(
        `SELECT DISTINCT e.show_id AS id FROM items e JOIN items s ON s.id = e.show_id
          WHERE e.library_id = ? AND e.kind = 'episode' AND e.match_state = 'unmatched' AND s.match_state = 'matched'`,
      )
      .all(libraryId) as { id: number }[];
    for (const s of stuck) {
      matchRoots.add(s.id);
      stuckShows.add(s.id);
    }
  }
  // Only roots whose items actually need metadata.
  for (const rootId of matchRoots) {
    const root = ctx.db.select().from(items).where(eq(items.id, rootId)).get();
    if (!root) continue;
    const needs =
      root.matchState === 'pending' ||
      stuckShows.has(root.id) ||
      (root.kind === 'show' &&
        ctx.db
          .select({ id: items.id })
          .from(items)
          .where(and(eq(items.showId, root.id), eq(items.matchState, 'pending')))
          .get() !== undefined);
    if (needs) report.matchItemIds.push(rootId);
  }

  // Missing files: only under roots we could read, outside unreadable sub-folders.
  const now = iso();
  const goneNow: number[] = [];
  for (const f of existing.values()) {
    if (seen.has(f.id) || dropped.includes(f.id)) continue;
    const root = okRoots.find((r) => isWithin(r, f.path));
    const configured = lib.paths.some((r) => isWithin(r, f.path));
    if (configured && !root) continue; // root offline: don't flag
    if (unreadable.some((d) => isWithin(d, f.path))) continue;
    goneNow.push(f.id);
    if (f.missingSince) continue;
    ctx.db.update(mediaFiles).set({ missingSince: now }).where(eq(mediaFiles.id, f.id)).run();
    report.missing++;
    if (f.itemId) touchedItems.add(f.itemId);
  }

  if (dropped.length) {
    ctx.db.update(mediaFiles).set({ missingSince: now }).where(inArray(mediaFiles.id, dropped)).run();
  }
  const graceDays = Number(ctx.settings.getValue<number>('missingGraceDays') ?? DEFAULT_MISSING_GRACE_DAYS);
  const pruned = pruneLibrary(ctx, libraryId, Number.isFinite(graceDays) ? graceDays : DEFAULT_MISSING_GRACE_DAYS);
  for (const ids of [dropped, opts.forgetMissing ? goneNow : []]) {
    const now2 = pruneLibrary(ctx, libraryId, 0, ids);
    pruned.files += now2.files;
    pruned.items.push(...now2.items);
  }
  for (const id of overlapping) pruned.items.push(...sweepEmpty(ctx, id));
  report.pruned = pruned.files;
  ctx.db.update(libraries).set({ lastScannedAt: now }).where(eq(libraries.id, libraryId)).run();

  const reindex = [...new Set([...touchedItems, ...pruned.items])];
  if (reindex.length) reindexItems(ctx, reindex);
  return report;
}
