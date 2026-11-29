/**
 * End credits and the scenes during/after them (mid- and post-credits scenes), found from
 * the film's trickplay thumbnails (one every few seconds, already on the data disk), so
 * nothing is read from the media drive.
 *
 * Also finds black bars baked into the picture (letterbox), for the player's "Crop bars" mode.
 *
 * Rolling credits are grey/white text on a true-black background: lots of black, sharp text
 * edges and no colour. A dim scene has black too but few edges (or a dark grey, not black,
 * background); a bright one has little black. The credits start where the film's tail turns
 * into a long, mostly-credits stretch; the scenes are the stretches of picture after that.
 * (A mid-credits scene that plays right after stylised title sequences, before the rolling
 * credits, looks like the film and simply plays.)
 */
import fs from 'node:fs';
import path from 'node:path';
import { and, eq, isNotNull, isNull, or } from 'drizzle-orm';
import sharp from 'sharp';
import type { Ctx } from '../context';
import { items, mediaFiles } from '../db/schema';
import { trickplayDir } from './trickplay';

export interface CreditsMarkers {
  start: number;
  scenes: { start: number; end: number }[];
  source: 'chapter' | 'video';
}

/** Per-thumbnail picture statistics (fractions of the sampled area). */
export interface TileStats {
  /** Time of the thumbnail (s). */
  t: number;
  /** True-black pixels. */
  black: number;
  /** Sharp light/dark steps between neighbouring samples (text). */
  edges: number;
  /** Clearly coloured pixels. */
  colorful: number;
}

/** How far back from the end to look: a quarter of the film, at most 25 minutes. */
export function tailWindowS(durationS: number): number {
  return Math.min(durationS * 0.25, 25 * 60);
}
const MIN_CREDITS_S = 60;
const MIN_SCENE_S = 20;

/** A thumbnail that looks like rolling credits (sparse or dense text on black), or black. */
export function isCreditsTile(s: Omit<TileStats, 't'>): boolean {
  if (s.colorful >= 0.02) return false;
  return s.black >= 0.97 || (s.black >= 0.6 && s.edges >= 0.012) || (s.black >= 0.35 && s.edges >= 0.045);
}

interface Run {
  credits: boolean;
  from: number; // tile index
  to: number; // inclusive
}

function runsOf(labels: boolean[]): Run[] {
  const out: Run[] = [];
  labels.forEach((c, i) => {
    const last = out.at(-1);
    if (last && last.credits === c) last.to = i;
    else out.push({ credits: c, from: i, to: i });
  });
  return out;
}

/** Fold runs shorter than `minTiles` into their neighbours (a lone logo card, a dark shot). */
function smooth(labels: boolean[], minTiles: number): boolean[] {
  const out = [...labels];
  for (const r of runsOf(labels)) {
    const len = r.to - r.from + 1;
    if (len >= minTiles || r.from === 0 || r.to === labels.length - 1) continue;
    const before = out[r.from - 1]!;
    const after = labels[r.to + 1]!;
    if (before === after) for (let i = r.from; i <= r.to; i++) out[i] = before;
  }
  return out;
}

/**
 * Credits markers from the tail thumbnails (in time order, `intervalS` apart). null when the
 * end of the film doesn't look like credits.
 */
export function findCredits(tiles: TileStats[], durationS: number, intervalS: number): CreditsMarkers | null {
  if (tiles.length < 4 || durationS <= 0) return null;
  const minCreditTiles = Math.max(2, Math.ceil(MIN_CREDITS_S / intervalS));
  // A picture gap shorter than a scene is folded into the credits (e.g. a title card).
  const labels = smooth(
    tiles.map(isCreditsTile),
    Math.max(2, Math.ceil(MIN_SCENE_S / intervalS)),
  );
  const runs = runsOf(labels);
  const timeOf = (i: number) => tiles[i]!.t;
  const endT = Math.min(durationS, timeOf(tiles.length - 1) + intervalS);
  // The earliest long credits run after which most of the remaining time is credits.
  let startIdx = -1;
  for (const r of runs) {
    if (!r.credits || r.to - r.from + 1 < minCreditTiles) continue;
    const from = timeOf(r.from);
    if (from < durationS * 0.6) continue;
    let creditsS = 0;
    for (const q of runs) if (q.credits && q.from >= r.from) creditsS += (q.to - q.from + 1) * intervalS;
    if (creditsS >= (endT - from) * 0.5) {
      startIdx = r.from;
      break;
    }
  }
  if (startIdx < 0) return null;
  const scenes: { start: number; end: number }[] = [];
  for (const r of runs) {
    if (r.credits || r.from <= startIdx) continue;
    const len = (r.to - r.from + 1) * intervalS;
    if (len < MIN_SCENE_S) continue;
    // Thumbnails mark the scene a little late: start from just after the last credits frame.
    const start = Math.max(timeOf(startIdx), timeOf(r.from) - intervalS * 0.7);
    const end = Math.min(endT, timeOf(r.to) + intervalS);
    scenes.push({ start: round1(start), end: round1(end) });
  }
  return { start: round1(Math.max(0, timeOf(startIdx) - intervalS * 0.5)), scenes, source: 'video' };
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Statistics for one thumbnail: the centre of the frame (letterbox bars left out). */
export function statsOf(raw: Buffer, width: number, height: number, channels: number): Omit<TileStats, 't'> {
  const x0 = Math.floor(width * 0.1);
  const x1 = Math.ceil(width * 0.9);
  const y0 = Math.floor(height * 0.2);
  const y1 = Math.ceil(height * 0.8);
  const lumAt = (i: number) => 0.2126 * raw[i]! + 0.7152 * raw[i + 1]! + 0.0722 * raw[i + 2]!;
  let n = 0;
  let black = 0;
  let edges = 0;
  let colorful = 0;
  for (let y = y0; y < y1; y += 2) {
    for (let x = x0; x < x1; x += 2) {
      const i = (y * width + x) * channels;
      const lum = lumAt(i);
      const sat = Math.max(raw[i]!, raw[i + 1]!, raw[i + 2]!) - Math.min(raw[i]!, raw[i + 1]!, raw[i + 2]!);
      n++;
      if (lum < 22) black++;
      if (Math.abs(lum - lumAt(i + 2 * channels)) > 40) edges++;
      if (sat > 45 && lum > 30) colorful++;
    }
  }
  return n ? { black: black / n, edges: edges / n, colorful: colorful / n } : { black: 0, edges: 0, colorful: 0 };
}

type Trickplay = NonNullable<(typeof mediaFiles.$inferSelect)['trickplay']>;

/** Call `cb` with the raw RGB pixels of each chosen thumbnail, reading each sheet once. */
async function readTiles(
  ctx: Ctx,
  fileId: number,
  tp: Trickplay,
  indices: number[],
  cb: (tile: Buffer, channels: number, index: number) => void,
): Promise<boolean> {
  const perSheet = tp.columns * tp.rows;
  const bySheet = new Map<number, number[]>();
  for (const i of indices) {
    if (i < 0 || i >= tp.count) continue;
    const sheet = Math.floor(i / perSheet);
    bySheet.set(sheet, [...(bySheet.get(sheet) ?? []), i]);
  }
  const dir = trickplayDir(ctx, fileId);
  for (const [sheet, list] of [...bySheet].sort((a, b) => a[0] - b[0])) {
    const file = path.join(dir, `${sheet}.jpg`);
    if (!fs.existsSync(file)) return false;
    const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    for (const index of list) {
      const k = index % perSheet;
      const left = (k % tp.columns) * tp.tileWidth;
      const top = Math.floor(k / tp.columns) * tp.tileHeight;
      if (left + tp.tileWidth > info.width || top + tp.tileHeight > info.height) continue;
      const tile = Buffer.alloc(tp.tileWidth * tp.tileHeight * info.channels);
      for (let y = 0; y < tp.tileHeight; y++) {
        const src = ((top + y) * info.width + left) * info.channels;
        data.copy(tile, y * tp.tileWidth * info.channels, src, src + tp.tileWidth * info.channels);
      }
      cb(tile, info.channels, index);
    }
  }
  return true;
}

/** Read the tail thumbnails of a file's trickplay sheets. */
export async function tailTileStats(ctx: Ctx, fileId: number): Promise<{ tiles: TileStats[]; intervalS: number; durationS: number } | null> {
  const f = ctx.db.select({ duration: mediaFiles.duration, trickplay: mediaFiles.trickplay }).from(mediaFiles).where(eq(mediaFiles.id, fileId)).get();
  const tp = f?.trickplay;
  if (!f?.duration || !tp) return null;
  const first = Math.max(0, Math.floor((f.duration - tailWindowS(f.duration)) / tp.intervalS));
  const tiles: TileStats[] = [];
  const indices = Array.from({ length: Math.max(0, tp.count - first) }, (_, k) => first + k);
  const ok = await readTiles(ctx, fileId, tp, indices, (tile, ch, index) =>
    tiles.push({ t: index * tp.intervalS, ...statsOf(tile, tp.tileWidth, tp.tileHeight, ch) }),
  );
  return ok ? { tiles, intervalS: tp.intervalS, durationS: f.duration } : null;
}

// ── Black bars ───────────────────────────────────────────────────────────

export interface PictureArea {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** Which rows and columns of one thumbnail are black edge to edge (and its mean brightness). */
export function blackLines(raw: Buffer, width: number, height: number, channels: number): { rows: boolean[]; cols: boolean[]; mean: number } {
  const rowSum = new Float64Array(height);
  const rowMax = new Float64Array(height);
  const colSum = new Float64Array(width);
  const colMax = new Float64Array(width);
  let total = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * channels;
      const l = 0.2126 * raw[i]! + 0.7152 * raw[i + 1]! + 0.0722 * raw[i + 2]!;
      rowSum[y]! += l;
      colSum[x]! += l;
      if (l > rowMax[y]!) rowMax[y] = l;
      if (l > colMax[x]!) colMax[x] = l;
      total += l;
    }
  }
  const black = (sum: number, n: number, max: number) => sum / n < 20 && max < 48;
  return {
    rows: Array.from(rowSum, (s, y) => black(s, width, rowMax[y]!)),
    cols: Array.from(colSum, (s, x) => black(s, height, colMax[x]!)),
    mean: total / (width * height),
  };
}

/**
 * Bars that are black in (nearly) every sampled thumbnail. Fades and night shots are outvoted
 * by the rest of the film; bars thinner than 3% are ignored (encoder edge noise).
 */
export function findBars(samples: { rows: boolean[]; cols: boolean[]; mean: number }[]): PictureArea {
  const none = { top: 0, bottom: 0, left: 0, right: 0 };
  const lit = samples.filter((s) => s.mean >= 12);
  if (lit.length < 6) return none;
  const voted = (n: number, pick: (s: (typeof lit)[number], i: number) => boolean) =>
    Array.from({ length: n }, (_, i) => lit.filter((s) => pick(s, i)).length >= lit.length * 0.9);
  const rows = voted(lit[0]!.rows.length, (s, i) => !!s.rows[i]);
  const cols = voted(lit[0]!.cols.length, (s, i) => !!s.cols[i]);
  const run = (list: boolean[]) => {
    let n = 0;
    while (n < list.length && list[n]) n++;
    return n;
  };
  const frac = (n: number, of: number) => (n / of >= 0.03 ? Math.round((n / of) * 1000) / 1000 : 0);
  const area = {
    top: frac(run(rows), rows.length),
    bottom: frac(run([...rows].reverse()), rows.length),
    left: frac(run(cols), cols.length),
    right: frac(run([...cols].reverse()), cols.length),
  };
  // "All bars" means a broken sample set, not a picture.
  return area.top + area.bottom >= 0.9 || area.left + area.right >= 0.9 ? none : area;
}

/** Bars of a file, from ~40 thumbnails spread over its middle (titles and credits left out). */
export async function detectPictureArea(ctx: Ctx, fileId: number): Promise<PictureArea | null> {
  const f = ctx.db.select({ trickplay: mediaFiles.trickplay }).from(mediaFiles).where(eq(mediaFiles.id, fileId)).get();
  const tp = f?.trickplay;
  if (!tp || tp.count < 10) return null;
  const from = Math.floor(tp.count * 0.1);
  const to = Math.floor(tp.count * 0.8);
  const step = Math.max(1, Math.floor((to - from) / 40));
  const indices: number[] = [];
  for (let i = from; i < to; i += step) indices.push(i);
  const samples: ReturnType<typeof blackLines>[] = [];
  const ok = await readTiles(ctx, fileId, tp, indices, (tile, ch) => samples.push(blackLines(tile, tp.tileWidth, tp.tileHeight, ch)));
  return ok ? findBars(samples) : null;
}

/** Credits from a chapter called "credits" (its start; scenes still come from the picture). */
export function creditsFromChapters(chapters: { start: number; title: string | null }[] | null | undefined): number | null {
  const c = chapters?.find((x) => /credit/i.test(x.title ?? ''));
  return c ? c.start : null;
}

/**
 * Job: from a file's thumbnails, find its black bars (any file) and, for films, the end
 * credits and the scenes in them. Stores both (credits null when none were found).
 */
export async function detectCredits(ctx: Ctx, fileId: number): Promise<CreditsMarkers | null> {
  const f = ctx.db
    .select({ chapters: mediaFiles.chapters, kind: items.kind })
    .from(mediaFiles)
    .innerJoin(items, eq(items.id, mediaFiles.itemId))
    .where(eq(mediaFiles.id, fileId))
    .get();
  const pictureArea = (await detectPictureArea(ctx, fileId)) ?? { top: 0, bottom: 0, left: 0, right: 0 };
  let markers: CreditsMarkers | null = null;
  if (f?.kind === 'movie') {
    const stats = await tailTileStats(ctx, fileId);
    markers = stats ? findCredits(stats.tiles, stats.durationS, stats.intervalS) : null;
    const chapter = creditsFromChapters(f.chapters);
    if (chapter !== null) markers = { start: chapter, scenes: (markers?.scenes ?? []).filter((s) => s.start > chapter), source: 'chapter' };
  }
  ctx.db.update(mediaFiles).set({ credits: markers, creditsCheckedAt: new Date().toISOString(), pictureArea }).where(eq(mediaFiles.id, fileId)).run();
  return markers;
}

/** Files with thumbnails not yet analysed for credits / black bars (or just `fileId`, if so). */
export function filesNeedingCredits(ctx: Ctx, fileId?: number): number[] {
  return ctx.db
    .select({ id: mediaFiles.id })
    .from(mediaFiles)
    .where(
      and(
        isNotNull(mediaFiles.trickplay),
        or(isNull(mediaFiles.creditsCheckedAt), isNull(mediaFiles.pictureArea)),
        isNull(mediaFiles.missingSince),
        fileId !== undefined ? eq(mediaFiles.id, fileId) : undefined,
      ),
    )
    .all()
    .map((r) => r.id);
}
