/**
 * Import watch history: Plex (sign in with a PIN or token, pick a server by name), Jellyfin,
 * Emby, Kodi, or a file.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireAdmin, requireUser } from '../auth/auth';
import type { Ctx } from '../context';

const address = z.string().trim().min(3).max(500);

export async function plexRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const admin = {
    preHandler: async (req: FastifyRequest) => {
      requireAdmin(req);
    },
  };

  // ── Plex ──

  app.get('/plex', admin, async () => ({ signedIn: !!ctx.plex.token(), import: ctx.plex.status() }));

  app.post('/plex/pin', admin, async () => ctx.plex.createPin());

  app.get('/plex/pin/:id', admin, async (req) => {
    const { id } = z.object({ id: z.coerce.number().int().positive() }).parse(req.params);
    return ctx.plex.checkPin(id);
  });

  app.put('/plex/token', admin, async (req) => {
    const { token } = z.object({ token: z.string().trim().min(8).max(200) }).parse(req.body);
    ctx.plex.setToken(token);
    return { signedIn: true };
  });

  app.delete('/plex/token', admin, async () => {
    ctx.plex.setToken(null);
    return { signedIn: false };
  });

  /** The person's Plex servers, by name only: opex finds an address that works itself. */
  app.get('/plex/servers', admin, async () => ctx.plex.servers());

  /** Read a Plex server's history for the signed-in opex user (`server` by name, or an address). */
  app.post('/plex/import', admin, async (req) => {
    const body = z.object({ server: z.string().trim().min(1).max(200).optional(), serverUrl: z.string().trim().url().max(500).optional() }).parse(req.body);
    return ctx.plex.start(requireUser(req).id, body);
  });

  app.get('/plex/import', admin, async () => ctx.plex.status());

  // ── Jellyfin, Emby, Kodi, a file ──

  app.get('/admin/import', admin, async () => ctx.imports.status());

  app.post('/admin/import/:source', admin, async (req) => {
    const { source } = z.object({ source: z.enum(['jellyfin', 'emby', 'kodi']) }).parse(req.params);
    const userId = requireUser(req).id;
    if (source === 'kodi') {
      const body = z.object({ url: address, username: z.string().max(200).optional(), password: z.string().max(500).optional() }).parse(req.body);
      return ctx.imports.start(userId, { source, ...body });
    }
    const body = z.object({ url: address, username: z.string().min(1).max(200), password: z.string().max(500) }).parse(req.body);
    return ctx.imports.start(userId, { source, ...body });
  });

  /** A JSON or CSV history file: `dryRun` shows what would happen, without writing. */
  app.post('/admin/import-file', { ...admin, bodyLimit: 32 * 1024 * 1024 }, async (req) => {
    const body = z.object({ name: z.string().max(300), text: z.string().max(30 * 1024 * 1024), dryRun: z.boolean().default(true) }).parse(req.body);
    return ctx.imports.file(requireUser(req).id, body.name, body.text, body.dryRun);
  });
}
