/**
 * User accounts, managed by admins: create, rename, reset a password, make or unmake an admin,
 * choose which libraries someone sees, and delete. Setup creates the first admin; this is the
 * only other way an account is made.
 */
import { createUserSchema, updateUserSchema, type AdminUser } from '@opex/shared';
import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { COOKIE_NAME, hashPassword, HttpError, requireAdmin } from '../auth/auth';
import type { Ctx } from '../context';
import { authSessions, users, type User } from '../db/schema';

const idParams = z.object({ id: z.coerce.number().int().positive() });

function toDto(ctx: Ctx, u: User): AdminUser {
  const seen = ctx.db
    .select({ at: sql<string | null>`max(${authSessions.lastSeenAt})` })
    .from(authSessions)
    .where(eq(authSessions.userId, u.id))
    .get();
  return {
    id: u.id,
    username: u.username,
    isAdmin: u.isAdmin,
    libraryIds: u.isAdmin ? null : (u.libraryIds ?? null),
    maxAge: u.isAdmin ? null : u.maxAge,
    hideUnrated: !u.isAdmin && u.maxAge !== null && u.hideUnrated,
    createdAt: u.createdAt,
    lastSeenAt: seen?.at ?? null,
  };
}

/** Accounts people sign in to (not the shadow accounts of friends' servers). */
export function localUsers(ctx: Ctx): User[] {
  return ctx.db.select().from(users).where(isNull(users.remoteLinkId)).all();
}

function adminCount(ctx: Ctx): number {
  return ctx.db.select({ n: sql<number>`count(*)` }).from(users).where(eq(users.isAdmin, true)).get()?.n ?? 0;
}

function usernameTaken(ctx: Ctx, username: string, exceptId?: number): boolean {
  const lower = username.toLowerCase();
  return ctx.db
    .select({ id: users.id, username: users.username })
    .from(users)
    .where(exceptId ? ne(users.id, exceptId) : undefined)
    .all()
    .some((u) => u.username.toLowerCase() === lower);
}

/** Only ids of libraries that exist; an empty list means "no libraries". */
function cleanLibraryIds(ctx: Ctx, ids: number[] | null): number[] | null {
  if (ids === null) return null;
  const existing = new Set(ctx.db.$client.prepare('SELECT id FROM libraries').all().map((r) => (r as { id: number }).id));
  return [...new Set(ids)].filter((id) => existing.has(id)).sort((a, b) => a - b);
}

export async function userRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.get('/admin/users', async (req): Promise<AdminUser[]> => {
    requireAdmin(req);
    return localUsers(ctx)
      .sort((a, b) => Number(b.isAdmin) - Number(a.isAdmin) || a.username.localeCompare(b.username))
      .map((u) => toDto(ctx, u));
  });

  app.post('/admin/users', async (req, reply): Promise<AdminUser> => {
    const admin = requireAdmin(req);
    const body = createUserSchema.parse(req.body);
    if (usernameTaken(ctx, body.username)) throw new HttpError(409, 'username_taken', 'That username is already in use');
    const passwordHash = await hashPassword(body.password);
    const created = ctx.db
      .insert(users)
      .values({
        username: body.username,
        passwordHash,
        isAdmin: body.isAdmin,
        libraryIds: body.isAdmin ? null : cleanLibraryIds(ctx, body.libraryIds),
        maxAge: body.isAdmin ? null : body.maxAge,
        hideUnrated: body.hideUnrated,
      })
      .returning()
      .get();
    ctx.log.info({ by: admin.username, username: created.username, isAdmin: created.isAdmin }, 'user created');
    return reply.status(201).send(toDto(ctx, created));
  });

  app.patch('/admin/users/:id', async (req): Promise<AdminUser> => {
    const admin = requireAdmin(req);
    const { id } = idParams.parse(req.params);
    const body = updateUserSchema.parse(req.body);
    const u = ctx.db.select().from(users).where(eq(users.id, id)).get();
    if (!u) throw new HttpError(404, 'not_found', 'User not found');
    if (body.username !== undefined && usernameTaken(ctx, body.username, id)) {
      throw new HttpError(409, 'username_taken', 'That username is already in use');
    }
    if (body.isAdmin === false && u.isAdmin) {
      if (id === admin.id) throw new HttpError(400, 'self_demote', 'You can’t remove your own admin rights');
      if (adminCount(ctx) <= 1) throw new HttpError(400, 'last_admin', 'There must be at least one admin');
    }
    const patch: Partial<User> = {};
    if (body.username !== undefined) patch.username = body.username;
    if (body.isAdmin !== undefined) patch.isAdmin = body.isAdmin;
    if (body.libraryIds !== undefined) patch.libraryIds = cleanLibraryIds(ctx, body.libraryIds);
    if (body.maxAge !== undefined) patch.maxAge = body.maxAge;
    if (body.hideUnrated !== undefined) patch.hideUnrated = body.hideUnrated;
    if ((body.isAdmin ?? u.isAdmin) === true) {
      patch.libraryIds = null;
      patch.maxAge = null;
    }
    if (body.password !== undefined) patch.passwordHash = await hashPassword(body.password);
    const updated = ctx.db.transaction((tx) => {
      const row = Object.keys(patch).length ? tx.update(users).set(patch).where(eq(users.id, id)).returning().get() : u;
      // A new password ends the user's other sign-ins (an admin resetting their own keeps this one).
      if (body.password !== undefined) {
        const keep = id === admin.id ? req.cookies?.[COOKIE_NAME] : undefined;
        const sessions = tx.select({ id: authSessions.id }).from(authSessions).where(eq(authSessions.userId, id)).all();
        for (const s of sessions) {
          if (keep && s.id === ctx.auth.sessionIdForToken(keep)) continue;
          tx.delete(authSessions).where(and(eq(authSessions.id, s.id), eq(authSessions.userId, id))).run();
        }
      }
      return row;
    });
    ctx.log.info({ by: admin.username, user: updated.username, fields: Object.keys(body) }, 'user updated');
    return toDto(ctx, updated);
  });

  app.delete('/admin/users/:id', async (req) => {
    const admin = requireAdmin(req);
    const { id } = idParams.parse(req.params);
    if (id === admin.id) throw new HttpError(400, 'self_delete', 'You can’t delete your own account');
    const u = ctx.db.select().from(users).where(eq(users.id, id)).get();
    if (!u) throw new HttpError(404, 'not_found', 'User not found');
    if (u.isAdmin && adminCount(ctx) <= 1) throw new HttpError(400, 'last_admin', 'There must be at least one admin');
    // Sessions, watch state, prefs, playlists and watchlist go with the account (ON DELETE CASCADE).
    ctx.db.delete(users).where(eq(users.id, id)).run();
    ctx.log.info({ by: admin.username, username: u.username }, 'user deleted');
    return { ok: true };
  });
}
