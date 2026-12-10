import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { z } from 'zod';
import { HttpError, requireUser } from '../auth/auth';
import type { Ctx } from '../context';
import { canSeeImage } from '../dto/queries';
import { ensureImageLocal } from '../metadata/artwork';
import { SHARP_INPUT, sniffImageFile } from '../metadata/imageFormat';
import { cacheRoot } from '../services/storage';

export const ALLOWED_WIDTHS = [80, 160, 240, 320, 480, 640, 960, 1280, 1920] as const;

/** Snap a requested width up to the next allowed width (max 1920). */
export function snapWidth(w: number | undefined): number {
  if (!w || !Number.isFinite(w)) return 640;
  return ALLOWED_WIDTHS.find((a) => a >= w) ?? 1920;
}

const CONTENT_TYPES = { webp: 'image/webp', avif: 'image/avif', jpeg: 'image/jpeg' } as const;

const query = z.object({
  w: z.coerce.number().int().min(1).max(10_000).optional(),
  f: z.enum(['webp', 'avif', 'jpeg', 'jpg']).optional(),
});

const rendering = new Map<string, Promise<void>>();

async function render(src: string, dest: string, width: number, format: keyof typeof CONTENT_TYPES): Promise<void> {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  // Files cached before formats were checked on the way in are checked again here.
  if (!sniffImageFile(src)) throw new Error('not a JPEG, PNG, GIF, WebP or AVIF');
  const tmp = `${dest}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  let pipeline = sharp(src, { failOn: 'none', ...SHARP_INPUT }).rotate().resize({ width, withoutEnlargement: true });
  if (format === 'webp') pipeline = pipeline.webp({ quality: 80, effort: 4 });
  else if (format === 'avif') pipeline = pipeline.avif({ quality: 55, effort: 4 });
  else pipeline = pipeline.flatten({ background: '#000000' }).jpeg({ quality: 82, mozjpeg: true });
  await pipeline.toFile(tmp);
  fs.renameSync(tmp, dest);
}

export async function imageRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.get('/img/:id', async (req, reply) => {
    const { id } = z.object({ id: z.coerce.number().int().positive() }).parse(req.params);
    const q = query.parse(req.query);
    const width = snapWidth(q.w);
    const format = q.f === 'jpg' ? 'jpeg' : (q.f ?? 'webp');
    if (!canSeeImage(ctx, requireUser(req).id, id)) throw new HttpError(404, 'not_found', 'Image not found');

    let img;
    try {
      img = await ensureImageLocal(ctx, id);
    } catch (err) {
      ctx.log.warn({ err: (err as Error).message, imageId: id }, 'image fetch failed');
      throw new HttpError(502, 'image_unavailable', "Couldn't fetch that image");
    }
    if (!img?.localPath) throw new HttpError(404, 'not_found', 'Image not found');

    // Images are immutable per id (a new TMDB path is a new row), so the ETag only needs the variant.
    const etag = `"${id}-${width}-${format}-${crypto.createHash('sha1').update(img.localPath).digest('hex').slice(0, 8)}"`;
    // private: the route needs a session, so shared proxies must not keep a copy.
    reply.header('Cache-Control', 'private, max-age=31536000, immutable');
    reply.header('ETag', etag);
    reply.header('Vary', 'Accept-Encoding');
    if (req.headers['if-none-match'] === etag) return reply.status(304).send();

    const dest = path.join(cacheRoot(ctx), 'img', String(id % 256), `${id}-${width}.${format}`);
    if (!fs.existsSync(dest)) {
      let job = rendering.get(dest);
      if (!job) {
        job = render(img.localPath, dest, width, format).finally(() => rendering.delete(dest));
        rendering.set(dest, job);
      }
      try {
        await job;
      } catch (err) {
        ctx.log.warn({ err: (err as Error).message, imageId: id }, 'image resize failed');
        throw new HttpError(500, 'image_error', "Couldn't process that image");
      }
    }
    reply.header('Content-Type', CONTENT_TYPES[format]);
    return reply.send(fs.createReadStream(dest));
  });
}
