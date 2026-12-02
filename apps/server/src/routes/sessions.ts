/**
 * Signed-in devices: your own sign-ins (Settings → Account), and any user's for admins (Users),
 * so a lost phone or a shared computer can be signed out from elsewhere.
 */
import { addressPlace, describeUserAgent, type DeviceSession } from '@opex/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { COOKIE_NAME, HttpError, publicSessionId, requireAdmin, requireUser } from '../auth/auth';
import type { Ctx } from '../context';
import type { authSessions } from '../db/schema';

const sessionParams = z.object({ sid: z.string().regex(/^[0-9a-f]{16}$/) });
const userParams = z.object({ id: z.coerce.number().int().positive() });

/** The stored id of the sign-in this request came with, if it came with a cookie. */
function currentSessionId(ctx: Ctx, req: FastifyRequest): string | null {
  const token = req.cookies?.[COOKIE_NAME];
  return token ? ctx.auth.sessionIdForToken(token) : null;
}

function toDto(row: typeof authSessions.$inferSelect, currentId: string | null): DeviceSession {
  const { name, kind } = describeUserAgent(row.userAgent);
  return {
    id: publicSessionId(row.id),
    name,
    kind,
    ip: row.ip ?? null,
    where: addressPlace(row.ip),
    createdAt: row.createdAt,
    lastSeenAt: row.lastSeenAt,
    current: row.id === currentId,
  };
}

export async function sessionRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const list = (userId: number, req: FastifyRequest) => {
    const current = currentSessionId(ctx, req);
    return ctx.auth.sessionsFor(userId).map((s) => toDto(s, current));
  };

  app.get('/me/sessions', async (req): Promise<DeviceSession[]> => list(requireUser(req).id, req));

  app.delete('/me/sessions/:sid', async (req) => {
    const user = requireUser(req);
    const { sid } = sessionParams.parse(req.params);
    const current = currentSessionId(ctx, req);
    if (current && publicSessionId(current) === sid) throw new HttpError(400, 'current_session', 'Use Sign out to sign this device out');
    if (!ctx.auth.revokeSession(user.id, sid)) throw new HttpError(404, 'not_found', 'That device is already signed out');
    ctx.log.info({ user: user.username }, 'signed out a device');
    return { ok: true };
  });

  app.post('/me/sessions/sign-out-others', async (req) => {
    const user = requireUser(req);
    const ended = ctx.auth.revokeOtherSessions(user.id, currentSessionId(ctx, req));
    ctx.log.info({ user: user.username, ended }, 'signed out other devices');
    return { ended };
  });

  app.get('/admin/users/:id/sessions', async (req): Promise<DeviceSession[]> => {
    requireAdmin(req);
    return list(userParams.parse(req.params).id, req);
  });

  app.delete('/admin/users/:id/sessions/:sid', async (req) => {
    const admin = requireAdmin(req);
    const { id } = userParams.parse(req.params);
    const { sid } = sessionParams.parse(req.params);
    if (!ctx.auth.revokeSession(id, sid)) throw new HttpError(404, 'not_found', 'That device is already signed out');
    ctx.log.info({ by: admin.username, userId: id }, 'signed out a user’s device');
    return { ok: true };
  });

  /** Every sign-in of that user (an admin doing it to themselves keeps this one). */
  app.delete('/admin/users/:id/sessions', async (req) => {
    const admin = requireAdmin(req);
    const { id } = userParams.parse(req.params);
    const ended = ctx.auth.revokeOtherSessions(id, id === admin.id ? currentSessionId(ctx, req) : null);
    ctx.log.info({ by: admin.username, userId: id, ended }, 'signed out all of a user’s devices');
    return { ended };
  });
}
