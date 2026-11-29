/**
 * Local metadata for titles TMDB doesn't have: Kodi/Plex-style `.nfo` files and artwork
 * files next to the media (poster.jpg, fanart.jpg, logo.png, <episode>-thumb.jpg…).
 * Media folders are only read, never written: local images are referenced in place.
 */
import fs from 'node:fs';
import path from 'node:path';
import { and, eq, isNull } from 'drizzle-orm';
import type { Ctx } from '../context';
import { images, itemImages, items, mediaFiles, type Item } from '../db/schema';
import { ensureImageLocal, type ImageType } from '../metadata/artwork';
import { sortTitleOf } from './parser';

export interface NfoInfo {
  title?: string;
  originalTitle?: string;
  year?: number;
  overview?: string;
  tagline?: string;
  releaseDate?: string;
  runtimeMin?: number;
  rating?: number;
  genres?: string[];
  studios?: string[];
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decode(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n: string) => ENTITIES[n.toLowerCase()] ?? m)
    .trim();
}

/** Every value of a top-level-ish tag (no nested markup), decoded. */
function tags(xml: string, name: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'gi');
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    if (/<[a-z]/i.test(m[1]!.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, ''))) continue; // a container (e.g. <ratings>)
    const v = decode(m[1]!);
    if (v) out.push(v);
  }
  return out;
}

const list = (values: string[]) => [...new Set(values.flatMap((v) => v.split(/\s*[,/|]\s*/)).filter(Boolean))];

/** Parse a Kodi-style .nfo (movie / tvshow / episodedetails). Non-XML (URL-only) files give {}. */
export function parseNfo(xml: string): NfoInfo {
  if (!/<(movie|tvshow|episodedetails)\b/i.test(xml)) return {};
  const first = (n: string) => tags(xml, n)[0];
  const info: NfoInfo = {};
  const title = first('title');
  if (title) info.title = title;
  const orig = first('originaltitle');
  if (orig && orig !== title) info.originalTitle = orig;
  const date = first('premiered') ?? first('aired') ?? first('releasedate');
  if (date && /^\d{4}-\d{2}-\d{2}/.test(date)) info.releaseDate = date.slice(0, 10);
  const year = Number(first('year') ?? date?.slice(0, 4));
  if (Number.isInteger(year) && year > 1800 && year < 2200) info.year = year;
  const plot = first('plot') ?? first('outline');
  if (plot) info.overview = plot;
  const tagline = first('tagline');
  if (tagline) info.tagline = tagline;
  const runtime = Number(first('runtime'));
  if (runtime > 0 && runtime < 1000) info.runtimeMin = Math.round(runtime);
  const rating = Number(first('rating') ?? first('value'));
  if (rating > 0 && rating <= 10) info.rating = Math.round(rating * 10) / 10;
  const genres = list(tags(xml, 'genre'));
  if (genres.length) info.genres = genres;
  const studios = list([...tags(xml, 'studio'), ...tags(xml, 'network')]);
  if (studios.length) info.studios = studios;
  return info;
}

export function readNfo(file: string): NfoInfo | null {
  try {
    if (fs.statSync(file).size > 512 * 1024) return null;
    return parseNfo(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// ── Artwork files ──────────────────────────────────────────────────────

const IMAGE_EXT = /\.(jpe?g|png|webp)$/i;

/** Lower-cased file name → real name, for one directory (cached per call). */
function listing(dir: string, cache: Map<string, Map<string, string>>): Map<string, string> {
  let m = cache.get(dir);
  if (!m) {
    m = new Map();
    try {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) if (e.isFile() && IMAGE_EXT.test(e.name)) m.set(e.name.toLowerCase(), e.name);
    } catch {
      /* unreadable: no local art */
    }
    cache.set(dir, m);
  }
  return m;
}

/** The first `<base>.<jpg|jpeg|png|webp>` in dir, by base name in order of preference. */
function findImage(dir: string, bases: string[], cache: Map<string, Map<string, string>>): string | null {
  const files = listing(dir, cache);
  for (const b of bases) {
    for (const ext of ['jpg', 'jpeg', 'png', 'webp']) {
      const hit = files.get(`${b}.${ext}`.toLowerCase());
      if (hit) return path.join(dir, hit);
    }
  }
  return null;
}

const SEASON_DIR = /^(season|series|staffel|saison|temporada)\s*\d+$|^specials$/i;

export interface LocalArt {
  poster?: string;
  backdrop?: string;
  logo?: string;
  still?: string;
}

const stemOf = (file: string) => path.basename(file, path.extname(file));

// ── Applying it ──────────────────────────────────────────────────────────

function hintsOf(item: Item): { userEdited?: string[]; userArtwork?: Record<string, string> } {
  return (item.hints ?? {}) as { userEdited?: string[]; userArtwork?: Record<string, string> };
}

const COLUMN = { poster: 'posterId', backdrop: 'backdropId', logo: 'logoId', still: 'stillId' } as const;

/** Reference a local image file (read in place) and link it to the item, unless the admin chose one. */
async function linkLocalImage(ctx: Ctx, item: Item, type: keyof typeof COLUMN, file: string): Promise<void> {
  if (type !== 'still' && hintsOf(item).userArtwork?.[type]) return;
  const imgType: ImageType = type;
  const sourcePath = `local:${file}`;
  ctx.db.insert(images).values({ type: imgType, sourcePath, localPath: file }).onConflictDoUpdate({ target: [images.sourcePath, images.type], set: { localPath: file } }).run();
  const img = ctx.db.select({ id: images.id }).from(images).where(and(eq(images.sourcePath, sourcePath), eq(images.type, imgType))).get()!;
  try {
    if (!(await ensureImageLocal(ctx, img.id))) return; // size + blurhash
  } catch (err) {
    ctx.log.warn({ err: (err as Error).message, file }, 'local artwork unreadable');
    return;
  }
  ctx.db.update(items).set({ [COLUMN[type]]: img.id }).where(eq(items.id, item.id)).run();
  ctx.db.insert(itemImages).values({ itemId: item.id, imageId: img.id }).onConflictDoNothing().run();
}

function applyInfo(ctx: Ctx, item: Item, info: NfoInfo): void {
  const edited = new Set(hintsOf(item).userEdited ?? []);
  const patch: Partial<Item> = {};
  const set = <K extends keyof NfoInfo & keyof Item>(k: K) => {
    if (info[k] !== undefined && !edited.has(k)) (patch as Record<string, unknown>)[k] = info[k];
  };
  set('title');
  set('originalTitle');
  set('year');
  set('overview');
  set('tagline');
  set('releaseDate');
  set('runtimeMin');
  set('rating');
  set('genres');
  set('studios');
  if (patch.title && !edited.has('title') && !edited.has('sortTitle')) patch.sortTitle = sortTitleOf(patch.title);
  if (Object.keys(patch).length) ctx.db.update(items).set({ ...patch, updatedAt: new Date().toISOString() }).where(eq(items.id, item.id)).run();
}

function filesOf(ctx: Ctx, itemId: number): string[] {
  return ctx.db
    .select({ path: mediaFiles.path })
    .from(mediaFiles)
    .where(and(eq(mediaFiles.itemId, itemId), isNull(mediaFiles.missingSince)))
    .all()
    .map((r) => r.path);
}

/**
 * Fill an unmatched film or show (and its seasons and episodes) from .nfo files and local
 * artwork. Fields the admin edited and artwork they picked are left alone. Returns the ids
 * of the items it touched.
 */
export async function applyLocalMetadata(ctx: Ctx, rootId: number): Promise<number[]> {
  const root = ctx.db.select().from(items).where(eq(items.id, rootId)).get();
  if (!root || root.tmdbId) return [];
  const cache = new Map<string, Map<string, string>>();
  const touched: number[] = [];

  if (root.kind === 'movie') {
    const file = filesOf(ctx, root.id)[0];
    if (!file) return [];
    const dir = path.dirname(file);
    const stem = stemOf(file);
    const info = readNfo(path.join(dir, `${stem}.nfo`)) ?? readNfo(path.join(dir, 'movie.nfo'));
    if (info) applyInfo(ctx, root, info);
    const art: LocalArt = {
      poster: findImage(dir, [`${stem}-poster`, 'poster', 'folder', 'cover', 'movie'], cache) ?? undefined,
      backdrop: findImage(dir, [`${stem}-fanart`, 'fanart', 'backdrop', 'background', 'art'], cache) ?? undefined,
      logo: findImage(dir, [`${stem}-clearlogo`, `${stem}-logo`, 'clearlogo', 'logo'], cache) ?? undefined,
    };
    for (const [type, f] of Object.entries(art) as [keyof LocalArt, string | undefined][]) if (f) await linkLocalImage(ctx, root, type, f);
    return [root.id];
  }
  if (root.kind !== 'show') return [];

  const episodes = ctx.db.select().from(items).where(and(eq(items.showId, root.id), eq(items.kind, 'episode'))).all();
  const seasons = ctx.db.select().from(items).where(and(eq(items.showId, root.id), eq(items.kind, 'season'))).all();
  const epFiles = new Map(episodes.map((e) => [e.id, filesOf(ctx, e.id)[0]]));
  // The show folder: above "Season NN" when episodes sit in season folders.
  const anyFile = [...epFiles.values()].find(Boolean);
  if (!anyFile) return [];
  let showDir = path.dirname(anyFile);
  if (SEASON_DIR.test(path.basename(showDir))) showDir = path.dirname(showDir);

  const info = readNfo(path.join(showDir, 'tvshow.nfo'));
  if (info) applyInfo(ctx, root, info);
  const showArt: LocalArt = {
    poster: findImage(showDir, ['poster', 'folder', 'cover', 'show'], cache) ?? undefined,
    backdrop: findImage(showDir, ['fanart', 'backdrop', 'background', 'art'], cache) ?? undefined,
    logo: findImage(showDir, ['clearlogo', 'logo'], cache) ?? undefined,
  };
  for (const [type, f] of Object.entries(showArt) as [keyof LocalArt, string | undefined][]) if (f) await linkLocalImage(ctx, root, type, f);
  touched.push(root.id);

  for (const s of seasons) {
    const n = s.seasonNumber ?? 0;
    const pad = String(n).padStart(2, '0');
    const names = n === 0 ? ['season-specials-poster', 'season00-poster'] : [`season${pad}-poster`, `season${n}-poster`];
    let poster = findImage(showDir, names, cache);
    if (!poster) {
      const ep = episodes.find((e) => e.parentId === s.id && epFiles.get(e.id));
      const dir = ep ? path.dirname(epFiles.get(ep.id)!) : null;
      if (dir && dir !== showDir) poster = findImage(dir, ['poster', 'folder', 'cover'], cache);
    }
    if (poster) {
      await linkLocalImage(ctx, s, 'poster', poster);
      touched.push(s.id);
    }
  }

  for (const e of episodes) {
    const file = epFiles.get(e.id);
    if (!file || e.tmdbId) continue;
    const dir = path.dirname(file);
    const stem = stemOf(file);
    const epInfo = readNfo(path.join(dir, `${stem}.nfo`));
    if (epInfo) {
      // An episode's .nfo often repeats the show name in its title ("Show - Full Story"): keep the part after it.
      if (epInfo.title && info?.title && epInfo.title.startsWith(`${info.title} - `)) epInfo.title = epInfo.title.slice(info.title.length + 3);
      applyInfo(ctx, e, epInfo);
    }
    const thumb = findImage(dir, [`${stem}-thumb`, stem], cache);
    if (thumb) await linkLocalImage(ctx, e, 'still', thumb);
    if (epInfo || thumb) touched.push(e.id);
  }
  return touched;
}
