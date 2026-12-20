/**
 * Artwork cache: TMDB images are downloaded once to `<dataDir>/artwork/<hash>.<ext>`
 * with their size and a 4×3 blurhash; `/img/:id` resizes from there.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ImageRef } from '@opex/shared';
import { encode } from 'blurhash';
import { and, eq } from 'drizzle-orm';
import sharp, { type OutputInfo } from 'sharp';
import { HttpError } from '../auth/auth';
import type { Ctx } from '../context';
import { images, type Image } from '../db/schema';
import { SHARP_INPUT, sniffImage, sniffImageFile } from './imageFormat';

export type ImageType = Image['type'];

export function artworkDir(ctx: Ctx): string {
  return path.join(ctx.config.dataDir, 'artwork');
}

export function imageRefOf(row: Pick<Image, 'id' | 'blurhash' | 'width' | 'height'> | null | undefined): ImageRef | null {
  if (!row) return null;
  return { id: row.id, blurhash: row.blurhash, width: row.width, height: row.height };
}

/** Insert (or find) an image row for a TMDB file path. Returns its id. */
export function upsertImage(
  ctx: Ctx,
  img: { type: ImageType; sourcePath: string; width?: number | null; height?: number | null; language?: string | null },
): number {
  const existing = ctx.db
    .select({ id: images.id })
    .from(images)
    .where(and(eq(images.sourcePath, img.sourcePath), eq(images.type, img.type)))
    .get();
  if (existing) return existing.id;
  const row = ctx.db
    .insert(images)
    .values({
      type: img.type,
      sourcePath: img.sourcePath,
      width: img.width ?? null,
      height: img.height ?? null,
      language: img.language ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: images.id })
    .get();
  if (row) return row.id;
  return ctx.db
    .select({ id: images.id })
    .from(images)
    .where(and(eq(images.sourcePath, img.sourcePath), eq(images.type, img.type)))
    .get()!.id;
}

export async function computeBlurhash(input: Buffer | string): Promise<string> {
  const { data, info } = await sharp(input, SHARP_INPUT)
    .resize(32, 32, { fit: 'inside' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return encode(new Uint8ClampedArray(data), info.width, info.height, 4, 3);
}

const inflight = new Map<number, Promise<Image | null>>();

/**
 * Make sure an image is on disk (download from TMDB if needed). Returns the
 * updated row, or null when the image doesn't exist / can't be fetched.
 */
export function ensureImageLocal(ctx: Ctx, imageId: number, signal?: AbortSignal): Promise<Image | null> {
  const running = inflight.get(imageId);
  if (running) return running;
  const p = doEnsure(ctx, imageId, signal).finally(() => inflight.delete(imageId));
  inflight.set(imageId, p);
  return p;
}

async function doEnsure(ctx: Ctx, imageId: number, signal?: AbortSignal): Promise<Image | null> {
  const row = ctx.db.select().from(images).where(eq(images.id, imageId)).get();
  if (!row) return null;
  if (row.localPath && fs.existsSync(row.localPath)) {
    if (row.blurhash && row.width) return row;
  }
  let file = row.localPath && fs.existsSync(row.localPath) ? row.localPath : null;
  if (!file) {
    if (!row.sourcePath.startsWith('/')) return null; // uploads must already be local
    // Some logos are SVG (WALL·E, Severance): TMDB draws them as PNG when asked for .png.
    const fetchPath = /\.svg$/i.test(row.sourcePath) ? row.sourcePath.replace(/\.svg$/i, '.png') : row.sourcePath;
    const url = `${ctx.config.tmdbImageBase.replace(/\/$/, '')}/original${fetchPath}`;
    const signals = [AbortSignal.timeout(30_000)];
    if (signal) signals.push(signal);
    const res = await fetch(url, { signal: AbortSignal.any(signals) });
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`image download failed (${res.status}) for ${row.sourcePath}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 25 * 1024 * 1024) throw new Error('image too large');
    if (!sniffImage(buf)) throw new Error(`image download for ${row.sourcePath} is not a JPEG, PNG, GIF, WebP or AVIF`);
    const ext = (path.extname(fetchPath).toLowerCase() || '.jpg').replace(/[^.a-z0-9]/g, '');
    const hash = crypto.createHash('sha1').update(`${row.type}:${row.sourcePath}`).digest('hex');
    const dir = artworkDir(ctx);
    fs.mkdirSync(dir, { recursive: true });
    file = path.join(dir, `${hash}${ext}`);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, file);
  }
  let width: number | null = row.width;
  let height: number | null = row.height;
  let blurhash: string | null = row.blurhash;
  try {
    if (!sniffImageFile(file)) throw new Error('not a JPEG, PNG, GIF, WebP or AVIF');
    const meta = await sharp(file, SHARP_INPUT).metadata();
    width = meta.width ?? width;
    height = meta.height ?? height;
    blurhash = await computeBlurhash(file);
  } catch (err) {
    ctx.log.warn({ err: (err as Error).message, imageId }, 'image decode failed');
  }
  ctx.db.update(images).set({ localPath: file, width, height, blurhash }).where(eq(images.id, imageId)).run();
  return { ...row, localPath: file, width, height, blurhash };
}

export interface EncodedUpload {
  data: Buffer;
  width: number;
  height: number;
  blurhash: string;
  /** First 32 hex chars of the SHA-256 of `data` (file names and source paths). */
  hash: string;
}

/**
 * Re-encode an uploaded image (posters, backdrops, logos, playlist covers): turned upright from
 * its EXIF orientation, fitted inside maxWidth x maxHeight without enlarging, then JPEG on black
 * or PNG with its transparency. Throws a 400 HttpError for files that aren't images.
 */
export async function encodeUpload(
  upload: Buffer,
  opts: { maxWidth: number; maxHeight: number; format: 'jpeg' | 'png'; quality?: number },
): Promise<EncodedUpload> {
  let out: { data: Buffer; info: OutputInfo };
  if (!sniffImage(upload)) throw new HttpError(400, 'invalid_image', 'Use a JPEG, PNG, GIF, WebP or AVIF image');
  try {
    const fitted = sharp(upload, { failOn: 'error', ...SHARP_INPUT })
      .rotate()
      .resize({ width: opts.maxWidth, height: opts.maxHeight, fit: 'inside', withoutEnlargement: true });
    out =
      opts.format === 'png'
        ? await fitted.png({ compressionLevel: 9 }).toBuffer({ resolveWithObject: true })
        : await fitted
            .flatten({ background: '#000000' })
            .jpeg({ quality: opts.quality ?? 85, mozjpeg: true })
            .toBuffer({ resolveWithObject: true });
  } catch {
    throw new HttpError(400, 'invalid_image', 'The file is not a supported image');
  }
  if (!out.info.width || !out.info.height) throw new HttpError(400, 'invalid_image', 'The file is not a supported image');
  return {
    data: out.data,
    width: out.info.width,
    height: out.info.height,
    blurhash: await computeBlurhash(out.data),
    hash: crypto.createHash('sha256').update(out.data).digest('hex').slice(0, 32),
  };
}

/**
 * Store an uploaded poster/backdrop (JPEG) or logo (PNG, transparency kept) in the artwork
 * cache and return its image row. Throws a 400 HttpError for files that aren't images.
 */
export async function storeUploadedArtwork(ctx: Ctx, type: 'poster' | 'backdrop' | 'logo', upload: Buffer): Promise<Image> {
  const out =
    type === 'logo'
      ? await encodeUpload(upload, { maxWidth: 1600, maxHeight: 800, format: 'png' })
      : await encodeUpload(upload, {
          maxWidth: type === 'poster' ? 2000 : 3840,
          maxHeight: type === 'poster' ? 3000 : 2160,
          format: 'jpeg',
          quality: 88,
        });
  const { hash, blurhash, width, height } = out;
  const dir = artworkDir(ctx);
  fs.mkdirSync(dir, { recursive: true });
  const localPath = path.join(dir, `upload-${hash}.${type === 'logo' ? 'png' : 'jpg'}`);
  fs.writeFileSync(localPath, out.data);
  const sourcePath = `upload:${hash}`;
  ctx.db
    .insert(images)
    .values({ type, sourcePath, localPath, width, height, blurhash })
    .onConflictDoUpdate({ target: [images.sourcePath, images.type], set: { localPath, width, height, blurhash } })
    .run();
  return ctx.db.select().from(images).where(and(eq(images.sourcePath, sourcePath), eq(images.type, type))).get()!;
}

/** Job handler: download a batch of images. */
export async function artworkJob(ctx: Ctx, payload: Record<string, unknown>, signal: AbortSignal, progress: (p: number) => void): Promise<void> {
  const ids = Array.isArray(payload.imageIds) ? payload.imageIds.filter((x): x is number => typeof x === 'number') : [];
  let failed = 0;
  for (let i = 0; i < ids.length; i++) {
    if (signal.aborted) throw new Error('aborted');
    try {
      await ensureImageLocal(ctx, ids[i]!, signal);
    } catch (err) {
      failed++;
      ctx.log.warn({ err: (err as Error).message, imageId: ids[i] }, 'artwork download failed');
    }
    progress((i + 1) / ids.length);
  }
  if (failed && failed === ids.length) throw new Error(`all ${failed} artwork downloads failed`);
}

/** Queue downloads for image ids in chunks. */
export function enqueueArtwork(ctx: Ctx, imageIds: number[], key: string): void {
  const unique = [...new Set(imageIds)].filter((id) => {
    const row = ctx.db.select({ localPath: images.localPath }).from(images).where(eq(images.id, id)).get();
    return row && !row.localPath;
  });
  for (let i = 0; i < unique.length; i += 25) {
    ctx.jobs.enqueue('artwork', { imageIds: unique.slice(i, i + 25) }, { dedupeKey: `artwork:${key}:${i / 25}` });
  }
}
