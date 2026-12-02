/** Settings → Server → Backups: saved backups, restore, and database upkeep (admins). */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpError, requireAdmin } from '../auth/auth';
import type { Ctx } from '../context';

export async function backupRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const admin = {
    preHandler: async (req: FastifyRequest) => {
      requireAdmin(req);
    },
  };

  app.get('/admin/backups', admin, async () => ctx.backups.info());

  /** Back up now: saved in the backups folder. */
  app.post('/admin/backups', admin, async () => ctx.backups.create('manual'));

  app.get<{ Params: { name: string } }>('/admin/backups/:name', admin, async (req, reply) => {
    const file = ctx.backups.file(req.params.name);
    reply.header('Content-Type', 'application/x-tar');
    reply.header('Content-Disposition', `attachment; filename="${req.params.name}"`);
    reply.header('Content-Length', fs.statSync(file).size);
    reply.header('Cache-Control', 'no-store');
    return reply.send(fs.createReadStream(file));
  });

  app.delete<{ Params: { name: string } }>('/admin/backups/:name', admin, async (req) => {
    ctx.backups.remove(req.params.name);
    return { ok: true };
  });

  /** Restore a saved backup: staged, then opex restarts. */
  app.post<{ Params: { name: string } }>('/admin/backups/:name/restore', admin, async (req) => ctx.backups.restoreFrom(ctx.backups.file(req.params.name)));

  /** Restore from an uploaded backup (.tar, or a bare opex.db). */
  app.post('/admin/backups-restore', admin, async (req) => {
    if (!req.isMultipart()) throw new HttpError(400, 'expected_multipart', 'Upload the backup as multipart/form-data');
    const part = await req.file({ limits: { fileSize: 64 * 1024 * 1024 * 1024, files: 1 } });
    if (!part) throw new HttpError(400, 'no_file', 'Choose a backup file');
    const tmp = path.join(ctx.config.dataDir, `restore-upload-${crypto.randomBytes(6).toString('hex')}.tmp`);
    try {
      await pipeline(part.file, fs.createWriteStream(tmp));
      if (part.file.truncated) throw new HttpError(413, 'too_large', 'That file is too large');
      return await ctx.backups.restoreFrom(tmp);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  });

  /** Optimise the database now. */
  app.post('/admin/backups/upkeep', admin, async () => ctx.backups.upkeep());
}
