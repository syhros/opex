/**
 * Linked servers. Two halves, and a server can play both at once:
 *
 *  Sharing (this server is "A"): the admin makes a one-time invite naming the libraries to share.
 *  The friend's server redeems it at POST /api/federation/accept and gets a long-lived token,
 *  stored here only as a hash (federation_links). Requests carrying that token act as a "shadow"
 *  user per person on the friend's server, restricted to the shared libraries, so watch state
 *  and per-library access work exactly as for local users.
 *
 *  Watching (this server is "B"): remote_servers keeps each friend's address and token; the
 *  proxy in proxy.ts forwards this server's users' requests there. Tokens never reach browsers.
 */
import crypto from 'node:crypto';
import { parseInvite, type AcceptInviteResponse, type PendingInvite, type RemoteServerInfo, type SharedLink, type SharingOverview, type SpeedTestResult, type FriendSpeeds } from '@opex/shared';
import { and, eq, gt, isNotNull, isNull } from 'drizzle-orm';
import { HttpError, type AuthUser } from '../auth/auth';
import type { Ctx } from '../context';
import { federationLinks, libraries, remoteServers, shareInvites, users, type FederationLink, type RemoteServer } from '../db/schema';
import { fetchForRemote, fetchPinnedCert } from './remoteFetch';

export const INVITE_DAYS = 7;
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const randomCode = (bytes: number) => crypto.randomBytes(bytes).toString('base64url');

function existingLibraries(ctx: Ctx, ids: number[]): { id: number; name: string; type: 'movies' | 'shows' }[] {
  const all = ctx.db.select({ id: libraries.id, name: libraries.name, type: libraries.type }).from(libraries).all();
  return all.filter((l) => ids.includes(l.id));
}

// ── Sharing (A) ──────────────────────────────────────────────────────────────

export function createInvite(ctx: Ctx, admin: AuthUser, input: { name: string; sharerName: string; libraryIds: number[]; url?: string }) {
  const libs = existingLibraries(ctx, input.libraryIds);
  if (!libs.length) throw new HttpError(400, 'no_libraries', 'Choose at least one library to share');
  const shareUrl = ctx.sharing.publicUrl();
  const url = (input.url ?? shareUrl)?.replace(/\/+$/, '');
  if (!url) throw new HttpError(400, 'no_address', 'First set up how friends reach this server (Tailscale or your router), or enter an address');
  // A router share's self-signed certificate travels in the invite, so the friend's server can pin it.
  const fp = url === shareUrl ? ctx.sharing.fingerprint() : null;
  const code = randomCode(24);
  const expiresAt = new Date(Date.now() + INVITE_DAYS * 86400_000).toISOString();
  const row = ctx.db
    .insert(shareInvites)
    .values({ name: input.name, sharerName: input.sharerName, libraryIds: libs.map((l) => l.id), codeHash: sha256(code), createdBy: admin.id, expiresAt })
    .returning()
    .get();
  ctx.log.info({ by: admin.username, friend: input.name, libraries: libs.length }, 'share invite created');
  return { id: row.id, invite: `opex:${url}#${code}${fp ? `~${fp}` : ''}`, expiresAt };
}

/** Redeem an invite (called by the friend's server). Single use, expires after INVITE_DAYS. */
export function acceptInvite(ctx: Ctx, code: string, remoteName: string): AcceptInviteResponse {
  const token = randomCode(32);
  const result = ctx.db.transaction((tx) => {
    const inv = tx
      .select()
      .from(shareInvites)
      .where(and(eq(shareInvites.codeHash, sha256(code)), isNull(shareInvites.usedAt), gt(shareInvites.expiresAt, new Date().toISOString())))
      .get();
    if (!inv) return null;
    tx.update(shareInvites).set({ usedAt: new Date().toISOString() }).where(eq(shareInvites.id, inv.id)).run();
    tx.insert(federationLinks).values({ name: inv.name, remoteName, libraryIds: inv.libraryIds, tokenHash: sha256(token) }).run();
    return inv;
  });
  if (!result) throw new HttpError(403, 'invalid_invite', 'This invite is not valid: it may have been used or have expired');
  ctx.log.info({ friend: result.name, server: remoteName }, 'share invite accepted');
  return { token, name: result.sharerName, libraries: existingLibraries(ctx, result.libraryIds), version: ctx.config.version };
}

export function linkForToken(ctx: Ctx, token: string): FederationLink | null {
  return ctx.db.select().from(federationLinks).where(eq(federationLinks.tokenHash, sha256(token))).get() ?? null;
}

/** Throttled "last seen" so every request doesn't write. */
const touched = new Map<string, number>();
function touch(key: string, write: () => void) {
  const now = Date.now();
  if (now - (touched.get(key) ?? 0) < 60_000) return;
  touched.set(key, now);
  write();
}

/**
 * The shadow user for a person on a linked server, created on first use. Its library access
 * always follows the link's shared libraries.
 */
export function shadowUser(ctx: Ctx, link: FederationLink, remoteUserKey: string, displayName: string): AuthUser {
  const nowIso = new Date().toISOString();
  touch(`link:${link.id}`, () => ctx.db.update(federationLinks).set({ lastSeenAt: nowIso }).where(eq(federationLinks.id, link.id)).run());
  const found = ctx.db
    .select()
    .from(users)
    .where(and(eq(users.remoteLinkId, link.id), eq(users.remoteUserKey, remoteUserKey)))
    .get();
  if (found) {
    if (found.displayName !== displayName) ctx.db.update(users).set({ displayName }).where(eq(users.id, found.id)).run();
    return { id: found.id, username: found.username, isAdmin: false };
  }
  // Usernames must be unique; a shadow account's can't collide with a real one (or be signed in to).
  const created = ctx.db
    .insert(users)
    .values({
      username: `~link${link.id}:${remoteUserKey}`,
      passwordHash: null,
      isAdmin: false,
      libraryIds: link.libraryIds,
      remoteLinkId: link.id,
      remoteUserKey,
      displayName,
    })
    .returning()
    .get();
  return { id: created.id, username: created.username, isAdmin: false };
}

export function sharingOverview(ctx: Ctx): SharingOverview {
  const nowIso = new Date().toISOString();
  const invites: PendingInvite[] = ctx.db
    .select()
    .from(shareInvites)
    .where(and(isNull(shareInvites.usedAt), gt(shareInvites.expiresAt, nowIso)))
    .all()
    .map((i) => ({ id: i.id, name: i.name, libraryIds: i.libraryIds, createdAt: i.createdAt, expiresAt: i.expiresAt }));
  const shadows = ctx.db.select().from(users).where(isNotNull(users.remoteLinkId)).all();
  const lastSeen = new Map(
    (ctx.db.$client.prepare('SELECT user_id AS userId, MAX(last_played_at) AS at FROM user_item_state GROUP BY user_id').all() as { userId: number; at: string | null }[]).map((r) => [r.userId, r.at]),
  );
  const links: SharedLink[] = ctx.db
    .select()
    .from(federationLinks)
    .all()
    .map((l) => ({
      id: l.id,
      name: l.name,
      remoteName: l.remoteName,
      libraryIds: l.libraryIds,
      createdAt: l.createdAt,
      lastSeenAt: l.lastSeenAt,
      people: shadows.filter((u) => u.remoteLinkId === l.id).map((u) => ({ displayName: u.displayName ?? '?', lastSeenAt: lastSeen.get(u.id) ?? null })),
    }));
  return { invites, links };
}

export function updateLink(ctx: Ctx, id: number, patch: { name?: string; libraryIds?: number[] }): void {
  const link = ctx.db.select().from(federationLinks).where(eq(federationLinks.id, id)).get();
  if (!link) throw new HttpError(404, 'not_found', 'Link not found');
  const libraryIds = patch.libraryIds ? existingLibraries(ctx, patch.libraryIds).map((l) => l.id) : undefined;
  if (libraryIds && !libraryIds.length) throw new HttpError(400, 'no_libraries', 'Choose at least one library to share');
  ctx.db.transaction((tx) => {
    tx.update(federationLinks)
      .set({ ...(patch.name ? { name: patch.name } : {}), ...(libraryIds ? { libraryIds } : {}) })
      .where(eq(federationLinks.id, id))
      .run();
    if (libraryIds) tx.update(users).set({ libraryIds }).where(eq(users.remoteLinkId, id)).run();
  });
}

/** Revoke: the token stops working and the friend's people's watch state here is deleted. */
export function revokeLink(ctx: Ctx, id: number): void {
  const res = ctx.db.delete(federationLinks).where(eq(federationLinks.id, id)).run();
  if (!res.changes) throw new HttpError(404, 'not_found', 'Link not found');
  ctx.log.info({ link: id }, 'share link revoked');
}

export function deleteInvite(ctx: Ctx, id: number): void {
  ctx.db.delete(shareInvites).where(eq(shareInvites.id, id)).run();
}

// ── Watching (B) ─────────────────────────────────────────────────────────────

export function remoteDto(r: RemoteServer): RemoteServerInfo {
  return { id: r.id, name: r.name, url: r.url, libraries: r.libraries, createdAt: r.createdAt, lastSeenAt: r.lastSeenAt, lastError: r.lastError, version: r.version };
}

export function getRemote(ctx: Ctx, id: number): RemoteServer {
  const r = ctx.db.select().from(remoteServers).where(eq(remoteServers.id, id)).get();
  if (!r) throw new HttpError(404, 'not_found', 'That server isn’t linked');
  return r;
}

/**
 * May this person use friends' servers? A friend's titles arrive without this server's age
 * limit or library choice applied (their lists don't even carry age ratings), so anyone with a
 * limit gets none of them: admins and unrestricted users only (decision D16).
 */
export function friendsAllowed(ctx: Pick<Ctx, 'db'>, userId: number): boolean {
  const u = ctx.db
    .select({ isAdmin: users.isAdmin, libraryIds: users.libraryIds, maxAge: users.maxAge, remoteLinkId: users.remoteLinkId })
    .from(users)
    .where(eq(users.id, userId))
    .get();
  if (!u) return false;
  if (u.isAdmin) return true;
  return u.remoteLinkId === null && u.libraryIds === null && u.maxAge === null;
}

/** The linked servers this person may use: all of them, or none (see friendsAllowed). */
export function remotesFor(ctx: Ctx, userId: number): RemoteServer[] {
  return friendsAllowed(ctx, userId) ? ctx.db.select().from(remoteServers).all() : [];
}

/** One linked server, for this person (403 when their account has limits). */
export function getRemoteFor(ctx: Ctx, userId: number, id: number): RemoteServer {
  if (!friendsAllowed(ctx, userId)) throw new HttpError(403, 'friends_not_allowed', 'Friends’ servers aren’t available on this account');
  return getRemote(ctx, id);
}

/** Redeem a friend's invite on their server and remember the link. */
export async function addRemoteServer(ctx: Ctx, invite: string, ourName: string, fetchImpl: typeof fetch = fetch): Promise<RemoteServerInfo> {
  const parsed = parseInvite(invite);
  if (!parsed) throw new HttpError(400, 'bad_invite', 'That doesn’t look like an opex invite (opex:https://…#code)');
  let certPem: string | null = null;
  if (parsed.fingerprint) {
    try {
      certPem = await fetchPinnedCert(parsed.url, parsed.fingerprint);
    } catch (err) {
      throw new HttpError(502, 'unreachable', (err as Error).message);
    }
  }
  const call = fetchForRemote({ certPem }, fetchImpl);
  let res: Response;
  try {
    res = await call(`${parsed.url}/api/federation/accept`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: parsed.code, name: ourName }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    throw new HttpError(502, 'unreachable', `Couldn’t reach ${parsed.url}: ${(err as Error).message}. Check the address, and that this server can reach it (for example over Tailscale).`);
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new HttpError(res.status === 403 ? 403 : 502, 'invite_refused', body?.message ?? `Their server answered ${res.status}`);
  }
  const accepted = (await res.json()) as AcceptInviteResponse;
  const row = ctx.db
    .insert(remoteServers)
    .values({ name: accepted.name, url: parsed.url, token: accepted.token, certPem, libraries: accepted.libraries, version: typeof accepted.version === 'string' ? accepted.version.slice(0, 32) : null, lastSeenAt: new Date().toISOString() })
    .returning()
    .get();
  ctx.log.info({ server: accepted.name, url: parsed.url }, 'linked to a friend’s server');
  resting.delete(row.id);
  return remoteDto(row);
}

/** Forget a friend's server, and tell it (best effort) so it can drop the link too. */
export async function removeRemoteServer(ctx: Ctx, id: number, fetchImpl: typeof fetch = fetch): Promise<void> {
  const r = getRemote(ctx, id);
  ctx.db.delete(remoteServers).where(eq(remoteServers.id, id)).run();
  resting.delete(id);
  await fetchForRemote(r, fetchImpl)(`${r.url}/api/federation/leave`, { method: 'POST', headers: { authorization: `Bearer ${r.token}` }, signal: AbortSignal.timeout(5000) }).catch(() => undefined);
}

/**
 * Why a friend's server couldn't be reached, in words for the Friends page and the banner on
 * their server ("Unreachable: …"), not fetch's own ("fetch failed", "This operation was aborted").
 */
export function unreachable(err: unknown): string {
  const e = err as { name?: string; message?: string; code?: string; cause?: { code?: string; message?: string } };
  const code = e?.cause?.code ?? e?.code ?? '';
  let why: string;
  if (e?.name === 'AbortError' || e?.name === 'TimeoutError' || /timed? ?out|aborted/i.test(e?.message ?? '') || code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'ETIMEDOUT')
    why = 'no answer in time';
  else if (code === 'ECONNREFUSED') why = 'nothing is answering at that address (is their opex running?)';
  else if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') why = 'their address can’t be found';
  else if (code === 'ECONNRESET' || code === 'UND_ERR_SOCKET') why = 'the connection dropped';
  else if (/certificate|cert/i.test(`${code} ${e?.message ?? ''} ${e?.cause?.message ?? ''}`)) why = 'their server’s certificate has changed';
  else why = e?.cause?.message ?? e?.message ?? 'unknown error';
  return `Unreachable: ${why}`;
}

/** A friend's server answered, but not with what was asked for (its status). */
export class FriendAnswered extends Error {
  constructor(readonly status: number) {
    super(`Their server answered ${status}`);
  }
}

/**
 * Note a failed request to a friend's server. One that answered is reachable: only a refusal
 * (their admin removed the link) is worth showing, and a library they no longer share means
 * their list changed, so it is asked for again. One that didn't answer rests (see friendResting).
 */
export function noteFriendFailure(ctx: Ctx, id: number, err: unknown): void {
  if (!(err instanceof FriendAnswered)) return noteRemoteResult(ctx, id, unreachable(err));
  if (err.status === 401 || err.status === 403) return noteRemoteResult(ctx, id, 'Your access was removed by their server');
  noteRemoteResult(ctx, id, null);
  if (err.status === 404) void refreshRemote(ctx, id).catch(() => undefined);
}

/** Friends that just failed to answer, until when: lists leave them out meanwhile. */
const resting = new Map<number, number>();
const REST_MS = 60_000;

/**
 * Did this friend fail to answer in the last minute? The joined library, Home and a title's
 * copies then go without them rather than wait out a timeout on every page (finding #51). A
 * request made for one of their titles still tries, and any answer ends the rest.
 */
export function friendResting(id: number): boolean {
  const until = resting.get(id);
  return until !== undefined && until > Date.now();
}

export function noteRemoteResult(ctx: Ctx, id: number, error: string | null): void {
  if (error === null) resting.delete(id);
  else if (error.startsWith('Unreachable')) resting.set(id, Date.now() + REST_MS);
  touch(`remote:${id}:${error ?? ''}`, () =>
    ctx.db
      .update(remoteServers)
      .set(error ? { lastError: error } : { lastSeenAt: new Date().toISOString(), lastError: null })
      .where(eq(remoteServers.id, id))
      .run(),
  );
}

/** Refresh the list of libraries a friend shares (their admin may have changed it). */
export async function refreshRemote(ctx: Ctx, id: number, fetchImpl: typeof fetch = fetch): Promise<RemoteServerInfo> {
  const r = getRemote(ctx, id);
  try {
    const res = await fetchForRemote(r, fetchImpl)(`${r.url}/api/federation/info`, { headers: { authorization: `Bearer ${r.token}` }, signal: AbortSignal.timeout(8000) });
    if (res.status === 401 || res.status === 403) throw new Error('Your access was removed by their server');
    if (!res.ok) throw new Error(`Their server answered ${res.status}`);
    const info = (await res.json()) as { libraries: RemoteServer['libraries']; version?: unknown };
    const version = typeof info.version === 'string' ? info.version.slice(0, 32) : null;
    const row = ctx.db.update(remoteServers).set({ libraries: info.libraries, version, lastSeenAt: new Date().toISOString(), lastError: null }).where(eq(remoteServers.id, id)).returning().get();
    return remoteDto(row);
  } catch (err) {
    const m = (err as Error).message;
    const msg = /^(Your access|Their server answered)/.test(m) ? m : unreachable(err);
    const row = ctx.db.update(remoteServers).set({ lastError: msg }).where(eq(remoteServers.id, id)).returning().get();
    return remoteDto(row);
  }
}

/**
 * How fast a friend's server is from here: one small request for latency, then download test
 * data for up to `seconds` (or `maxMb`) and time it.
 */
export async function speedTest(ctx: Ctx, id: number, fetchImpl: typeof fetch = fetch, seconds = 8, maxMb = 64): Promise<SpeedTestResult> {
  const r = getRemote(ctx, id);
  const call = fetchForRemote(r, fetchImpl);
  const auth = { authorization: `Bearer ${r.token}` };
  const t0 = performance.now();
  const ping = await call(`${r.url}/api/federation/info`, { headers: auth, signal: AbortSignal.timeout(10_000) }).catch((err: Error) => {
    throw new HttpError(502, 'friend_unreachable', `Couldn’t reach ${r.name}: ${err.message}`);
  });
  await ping.arrayBuffer();
  if (!ping.ok) throw new HttpError(502, 'friend_refused', `${r.name} answered ${ping.status}`);
  const latencyMs = Math.round(performance.now() - t0);

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), seconds * 1000);
  let bytes = 0;
  const start = performance.now();
  try {
    const res = await call(`${r.url}/api/federation/speedtest?mb=${maxMb}`, { headers: auth, signal: abort.signal });
    if (!res.ok || !res.body) throw new HttpError(502, 'friend_refused', `${r.name} answered ${res.status}`);
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
    }
  } catch (err) {
    if (!abort.signal.aborted) throw err instanceof HttpError ? err : new HttpError(502, 'speedtest_failed', (err as Error).message);
  } finally {
    clearTimeout(timer);
  }
  const elapsed = (performance.now() - start) / 1000;
  noteRemoteResult(ctx, id, null);
  return { mbps: Math.round(((bytes * 8) / 1e6 / Math.max(elapsed, 0.001)) * 10) / 10, latencyMs, bytes, seconds: Math.round(elapsed * 10) / 10 };
}

const SPEED_MS = 10 * 60_000;
const speeds = new Map<number, { at: number; result: { mbps: number; latencyMs: number } | null }>();
const speedRuns = new Map<number, Promise<{ mbps: number; latencyMs: number } | null>>();

/**
 * Recent download speed from friends' servers (a short test, kept for 10 minutes), for picking
 * which copy of a title to play. null: the friend couldn't be reached.
 */
export async function friendSpeeds(ctx: Ctx, ids: number[], fetchImpl: typeof fetch = fetch): Promise<FriendSpeeds> {
  const known = new Set(ctx.db.select({ id: remoteServers.id }).from(remoteServers).all().map((r) => r.id));
  const out: FriendSpeeds = {};
  await Promise.all(
    [...new Set(ids)]
      .filter((id) => known.has(id))
      .map(async (id) => {
        const hit = speeds.get(id);
        if (hit && Date.now() - hit.at < SPEED_MS) {
          out[id] = hit.result;
          return;
        }
        let run = speedRuns.get(id);
        if (!run) {
          run = speedTest(ctx, id, fetchImpl, 2, 8)
            .then((r) => ({ mbps: r.mbps, latencyMs: r.latencyMs }))
            .catch(() => null)
            .then((result) => {
              speeds.set(id, { at: Date.now(), result });
              speedRuns.delete(id);
              return result;
            });
          speedRuns.set(id, run);
        }
        out[id] = await run;
      }),
  );
  return out;
}

export function forgetFriendSpeeds(): void {
  speeds.clear();
}

export function sharedLibrariesFor(ctx: Ctx, link: FederationLink) {
  return existingLibraries(ctx, link.libraryIds);
}
