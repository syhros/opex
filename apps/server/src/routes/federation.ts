/**
 * Linked servers: sharing this server's libraries with friends (/sharing, admin), the
 * server-to-server endpoints a friend's server calls (/federation), and the friends' servers this
 * one can watch (/friends). See federation/service.ts for the model.
 */
import {
  acceptInviteSchema,
  addRemoteServerSchema,
  createInviteSchema,
  remoteAccessSchema,
  sharingSetupSchema,
  updateLinkSchema,
  type CreatedInvite,
  type RemoteAccessStatus,
  type RemoteServerInfo,
  type SharingOverview,
  type SharingSetupStatus,
  type FriendSpeeds,
  type SpeedTestResult,
} from '@opex/shared';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, requireAdmin, requireUser } from '../auth/auth';
import { ipKey } from '../auth/loginThrottle';
import type { Ctx } from '../context';
import {
  acceptInvite,
  addRemoteServer,
  createInvite,
  deleteInvite,
  refreshRemote,
  remoteDto,
  remotesFor,
  removeRemoteServer,
  revokeLink,
  sharedLibrariesFor,
  sharingOverview,
  speedTest,
  friendSpeeds,
  updateLink,
} from '../federation/service';

const idParams = z.object({ id: z.coerce.number().int().positive() });

export async function federationRoutes(app: FastifyInstance, ctx: Ctx, fetchImpl: typeof fetch = fetch): Promise<void> {
  // ── Sharing this server (admin) ──────────────────────────────────────────
  app.get('/sharing', async (req): Promise<SharingOverview> => {
    requireAdmin(req);
    return sharingOverview(ctx);
  });

  app.post('/sharing/invites', async (req, reply): Promise<CreatedInvite> => {
    const admin = requireAdmin(req);
    return reply.status(201).send(createInvite(ctx, admin, createInviteSchema.parse(req.body)));
  });

  app.delete('/sharing/invites/:id', async (req) => {
    requireAdmin(req);
    deleteInvite(ctx, idParams.parse(req.params).id);
    return { ok: true };
  });

  app.patch('/sharing/links/:id', async (req) => {
    requireAdmin(req);
    updateLink(ctx, idParams.parse(req.params).id, updateLinkSchema.parse(req.body));
    return sharingOverview(ctx);
  });

  app.delete('/sharing/links/:id', async (req) => {
    requireAdmin(req);
    revokeLink(ctx, idParams.parse(req.params).id);
    return { ok: true };
  });

  // ── Called by a friend's server ──────────────────────────────────────────
  // No session: the invite code is the credential. Rate limited against guessing.
  app.post('/federation/accept', { config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: (req) => ipKey(req.ip) } } }, async (req) => {
    const body = acceptInviteSchema.parse(req.body);
    return acceptInvite(ctx, body.code, body.name);
  });

  app.get('/federation/info', async (req) => {
    const link = req.federationLink;
    if (!link) throw new HttpError(401, 'unauthorized', 'A linked server’s token is required');
    return { version: ctx.config.version, libraries: sharedLibrariesFor(ctx, link) };
  });

  /** Test data for a linked server's speed test: up to 64 MB of incompressible bytes. */
  app.get('/federation/speedtest', async (req, reply) => {
    if (!req.federationLink) throw new HttpError(401, 'unauthorized', 'A linked server’s token is required');
    const { mb } = z.object({ mb: z.coerce.number().int().min(1).max(64).default(16) }).parse(req.query);
    const chunk = crypto.randomBytes(256 * 1024);
    let left = mb * 4;
    const body = new Readable({
      read() {
        this.push(left-- > 0 ? chunk : null);
      },
    });
    reply.header('content-type', 'application/octet-stream');
    reply.header('cache-control', 'no-store');
    reply.header('content-length', String(mb * 1024 * 1024));
    return reply.send(body);
  });

  app.post('/federation/leave', async (req) => {
    const link = req.federationLink;
    if (!link) throw new HttpError(401, 'unauthorized', 'A linked server’s token is required');
    revokeLink(ctx, link.id);
    return { ok: true };
  });

  // ── Friends' servers this one can watch ──────────────────────────────────
  // What each friend shares (and their version) is asked for again, in the background, when the
  // list is wanted and the last ask is half an hour old: a library they add then shows up here
  // without anyone pressing Refresh. The answer reaches the next listing.
  const asked = new Map<number, number>();
  const ASK_EVERY_MS = 30 * 60_000;
  app.get('/friends/servers', async (req): Promise<RemoteServerInfo[]> => {
    const rows = remotesFor(ctx, requireUser(req).id);
    const now = Date.now();
    for (const r of rows) {
      const last = asked.get(r.id);
      if (last !== undefined && now - last < ASK_EVERY_MS) continue;
      asked.set(r.id, now);
      void refreshRemote(ctx, r.id, fetchImpl).catch(() => undefined);
    }
    return rows.map(remoteDto);
  });

  app.post('/friends/servers', async (req, reply): Promise<RemoteServerInfo> => {
    const admin = requireAdmin(req);
    const body = addRemoteServerSchema.parse(req.body);
    const added = await addRemoteServer(ctx, body.invite, body.name ?? `${admin.username}'s opex`, fetchImpl);
    return reply.status(201).send(added);
  });

  app.post('/friends/servers/:id/refresh', async (req): Promise<RemoteServerInfo> => {
    requireUser(req);
    return refreshRemote(ctx, idParams.parse(req.params).id, fetchImpl);
  });

  /** Recent speed from each friend's server (?ids=1,2), for picking which copy of a title to play. */
  app.get('/friends/servers/speeds', async (req): Promise<FriendSpeeds> => {
    requireUser(req);
    if (req.federationLink) throw new HttpError(403, 'not_allowed', 'Not available to linked servers');
    const { ids } = z.object({ ids: z.string().max(200).default('') }).parse(req.query);
    const list = ids.split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 20);
    return friendSpeeds(ctx, list, fetchImpl);
  });

  app.post('/friends/servers/:id/speedtest', { config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (req): Promise<SpeedTestResult> => {
    requireUser(req);
    return speedTest(ctx, idParams.parse(req.params).id, fetchImpl);
  });

  // ── How friends reach this server (admin) ────────────────────────────────
  app.get('/sharing/setup', async (req): Promise<SharingSetupStatus> => {
    requireAdmin(req);
    return ctx.sharing.status();
  });

  app.put('/sharing/setup', async (req): Promise<SharingSetupStatus> => {
    requireAdmin(req);
    return ctx.sharing.setup(sharingSetupSchema.parse(req.body));
  });

  // ── Reaching your own opex from anywhere (admin) ─────────────────────────
  app.get('/remote-access', async (req): Promise<RemoteAccessStatus> => {
    requireAdmin(req);
    return ctx.sharing.remoteAccess();
  });

  app.put('/remote-access', async (req): Promise<RemoteAccessStatus> => {
    requireAdmin(req);
    const body = remoteAccessSchema.parse(req.body);
    return ctx.sharing.setRemoteAccess(body.enabled, body.replace);
  });

  app.delete('/friends/servers/:id', async (req) => {
    requireAdmin(req);
    await removeRemoteServer(ctx, idParams.parse(req.params).id, fetchImpl);
    return { ok: true };
  });
}
