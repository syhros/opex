/** Import from Plex: sign in (PIN or token), pick a server, read history and the watchlist. */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireAdmin, requireUser } from '../auth/auth';
import type { Ctx } from '../context';

export async function plexRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const admin = {
    preHandler: async (req: FastifyRequest) => {
      requireAdmin(req);
    },
  };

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

  app.get('/plex/servers', admin, async () => ctx.plex.servers());

  /** Read the server's history and the watchlist for the signed-in opex user. */
  app.post('/plex/import', admin, async (req) => {
    const { serverUrl } = z.object({ serverUrl: z.string().trim().url().max(500) }).parse(req.body);
    return ctx.plex.start(requireUser(req).id, serverUrl);
  });

  app.get('/plex/import', admin, async () => ctx.plex.status());
}
