/** Offline copies for phones (see offline/service.ts). */
import fs from 'node:fs';
import { offlinePlanSchema, offlinePrepareSchema } from '@opex/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, requireUser } from '../auth/auth';
import type { Ctx } from '../context';
import { parseRange } from '../http/range';

const keyParams = z.object({ key: z.string().regex(/^[a-f0-9]{20}$/) });
const keysQuery = z.object({ keys: z.string().max(4200).transform((s) => s.split(',').filter((k) => /^[a-f0-9]{20}$/.test(k))) });
const subParams = keyParams.extend({ streamId: z.coerce.number().int().positive() });

export async function offlineRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.post('/offline', async (req) => {
    const user = requireUser(req);
    const body = offlinePrepareSchema.parse(req.body);
    return ctx.offline.prepare(user, body.itemId, body.quality, body.device);
  });

  /** What each quality would make of these titles, for the Download picker. Nothing is started. */
  app.post('/offline/plan', async (req) => {
    const user = requireUser(req);
    const body = offlinePlanSchema.parse(req.body);
    return ctx.offline.plan(user, body.itemIds, body.device);
  });

  /** Several copies at once (?keys=a,b): how the ones being waited for are doing. Unknown ones are left out. */
  app.get('/offline', async (req) => ctx.offline.list(requireUser(req), keysQuery.parse(req.query).keys));

  app.get('/offline/:key', async (req) => ctx.offline.get(requireUser(req), keyParams.parse(req.params).key));

  app.delete('/offline/:key', async (req, reply) => {
    ctx.offline.cancel(requireUser(req), keyParams.parse(req.params).key);
    return reply.status(204).send();
  });

  /** The MP4, with HTTP ranges: the phone fetches it in pieces so a dropped download resumes. */
  app.get('/offline/:key/file.mp4', async (req, reply) => {
    const file = ctx.offline.fileFor(requireUser(req), keyParams.parse(req.params).key);
    let size: number;
    try {
      size = fs.statSync(file).size;
    } catch {
      throw new HttpError(410, 'file_missing', 'File missing');
    }
    reply.header('Accept-Ranges', 'bytes').header('Content-Type', 'video/mp4').header('Cache-Control', 'private, no-store');
    const range = parseRange(req.headers.range, size);
    if (range.kind === 'full') return reply.header('Content-Length', String(size)).send(fs.createReadStream(file));
    if (range.kind === 'unsatisfiable') return reply.status(416).header('Content-Range', `bytes */${size}`).send();
    const { start, end } = range;
    return reply
      .status(206)
      .header('Content-Range', `bytes ${start}-${end}/${size}`)
      .header('Content-Length', String(end - start + 1))
      .send(fs.createReadStream(file, { start, end }));
  });

  app.get('/offline/:key/subs/:streamId.vtt', async (req, reply) => {
    const { key, streamId } = subParams.parse(req.params);
    const vtt = await ctx.offline.subtitleFor(requireUser(req), key, streamId);
    return reply.header('Content-Type', 'text/vtt; charset=utf-8').header('Cache-Control', 'private, no-store').send(vtt);
  });
}
