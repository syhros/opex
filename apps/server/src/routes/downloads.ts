/** Downloads: Prowlarr search, sending releases to qBittorrent, and their progress. */
import fs from 'node:fs';
import {
  downloadSettingsPatchSchema,
  grabSchema,
  releaseSearchSchema,
  type DownloadInfo,
} from '@opex/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, requireAdmin, requireUser, type AuthUser } from '../auth/auth';
import type { Ctx } from '../context';
import { serviceHttpError } from '../downloads/clients';
import { parseRange } from '../http/range';
import { downloadsForItem } from '../downloads/service';
import { downloadsVisibleTo } from '../downloads/visibility';

const idParams = z.object({ id: z.coerce.number().int().positive() });

export async function downloadRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const svc = ctx.downloads;
  const wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      throw serviceHttpError(err);
    }
  };

  app.get('/downloads/settings', async (req) => {
    requireAdmin(req);
    return svc.settingsResponse();
  });

  app.put('/downloads/settings', async (req) => {
    requireAdmin(req);
    return svc.updateSettings(downloadSettingsPatchSchema.parse(req.body ?? {}));
  });

  app.post('/downloads/test', async (req) => {
    requireAdmin(req);
    return svc.test();
  });

  /** Releases for a film, show, season or episode. */
  app.post('/downloads/search', async (req) => {
    requireAdmin(req);
    const input = releaseSearchSchema.parse(req.body);
    return wrap(() => svc.search(input));
  });

  /** Send a search result to qBittorrent. */
  app.post('/downloads', async (req) => {
    const user = requireAdmin(req);
    const { releaseId } = grabSchema.parse(req.body);
    return wrap(() => svc.grab(user, releaseId));
  });

  const visibleTo = (user: AuthUser, list: DownloadInfo[]) => downloadsVisibleTo(ctx, user, list);

  app.get('/downloads', async (req): Promise<DownloadInfo[]> => visibleTo(requireUser(req), svc.list()));

  app.get('/items/:id/downloads', async (req): Promise<DownloadInfo[]> =>
    visibleTo(requireUser(req), downloadsForItem(ctx, idParams.parse(req.params).id)),
  );

  app.post('/downloads/:id/pause', async (req) => {
    requireAdmin(req);
    const { id } = idParams.parse(req.params);
    return wrap(() => svc.pause(id));
  });

  app.post('/downloads/:id/resume', async (req) => {
    requireAdmin(req);
    const { id } = idParams.parse(req.params);
    return wrap(() => svc.resume(id));
  });

  app.delete('/downloads/:id', async (req) => {
    requireAdmin(req);
    const { id } = idParams.parse(req.params);
    const q = z
      .object({
        fromQbit: z.enum(['0', '1']).default('0'),
        deleteFiles: z.enum(['0', '1']).default('0'),
      })
      .parse(req.query ?? {});
    await wrap(() =>
      svc.remove(id, {
        fromQbit: q.fromQbit === '1' || q.deleteFiles === '1',
        deleteFiles: q.deleteFiles === '1',
      }),
    );
    return { ok: true };
  });

  /**
   * ffmpeg reads files that are still downloading through here: ranges wait for their pieces
   * instead of returning zeros. Loopback only, behind an unguessable token.
   */
  app.get('/internal/partial/:token', async (req, reply) => {
    const ip = req.socket.remoteAddress ?? '';
    if (!/^(127\.|::1$|::ffff:127\.)/.test(ip))
      throw new HttpError(403, 'forbidden', 'Loopback only');
    const { token } = z.object({ token: z.string().regex(/^[a-f0-9]{32}$/) }).parse(req.params);
    const file = svc.pathForToken(token);
    if (!file) throw new HttpError(404, 'not_found', 'Unknown file');
    let size: number;
    try {
      size = fs.statSync(file).size;
    } catch {
      throw new HttpError(410, 'file_missing', 'File missing');
    }
    reply.header('Accept-Ranges', 'bytes').header('Content-Type', 'application/octet-stream');
    const range = parseRange(req.headers.range, size);
    if (range.kind === 'unsatisfiable')
      return reply.status(416).header('Content-Range', `bytes */${size}`).send();
    const start = range.kind === 'partial' ? range.start : 0;
    const end = range.kind === 'partial' ? range.end : size - 1;
    if (range.kind === 'partial')
      reply.status(206).header('Content-Range', `bytes ${start}-${end}/${size}`);
    reply.header('Content-Length', String(end - start + 1));
    return reply.send(svc.gatedStream(file, start, end));
  });
}
