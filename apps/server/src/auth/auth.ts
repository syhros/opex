import crypto from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { and, desc, eq, gt, ne } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from '../config';
import type { DB } from '../db';
import { authSessions, users, type User } from '../db/schema';
import type { FederationLink } from '../db/schema';
import type { SettingsService } from '../services/settings';

export const COOKIE_NAME = 'opex_session';

// argon2id with OWASP-recommended parameters.
const ARGON_OPTS = { memoryCost: 19456, timeCost: 2, parallelism: 1, algorithm: 2 as const };

export async function hashPassword(pw: string): Promise<string> {
  return hash(pw, ARGON_OPTS);
}

export async function verifyPassword(stored: string, pw: string): Promise<boolean> {
  try {
    return await verify(stored, pw);
  } catch {
    return false;
  }
}

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

/** How a sign-in is named to its owner: the start of its stored hash (never the token). */
export const publicSessionId = (storedId: string): string => storedId.slice(0, 16);

export interface AuthUser {
  id: number;
  username: string;
  isAdmin: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    user: AuthUser | null;
    /** Set when a linked friend's server called with its token (federation/service.ts). */
    federationLink: FederationLink | null;
  }
}

export class AuthService {
  constructor(
    private readonly db: DB,
    private readonly config: Config,
    private readonly settings: SettingsService,
  ) {}

  createSession(userId: number, userAgent: string | undefined, ip?: string): { token: string; expiresAt: Date } {
    const token = crypto.randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + this.config.sessionDays * 86400_000);
    this.db
      .insert(authSessions)
      .values({ id: sha256(token), userId, expiresAt: expiresAt.toISOString(), userAgent: userAgent?.slice(0, 300), ip: ip?.slice(0, 64) ?? null })
      .run();
    return { token, expiresAt };
  }

  /** A user's sign-ins that haven't expired, most recently used first. */
  sessionsFor(userId: number): (typeof authSessions.$inferSelect)[] {
    const now = new Date().toISOString();
    return this.db
      .select()
      .from(authSessions)
      .where(and(eq(authSessions.userId, userId), gt(authSessions.expiresAt, now)))
      .orderBy(desc(authSessions.lastSeenAt))
      .all();
  }

  /**
   * End one of a user's sign-ins by its public id (the start of the stored hash, never the
   * token). False when there's no such sign-in.
   */
  revokeSession(userId: number, publicId: string): boolean {
    const row = this.sessionsFor(userId).find((s) => publicSessionId(s.id) === publicId);
    if (!row) return false;
    this.db.delete(authSessions).where(and(eq(authSessions.id, row.id), eq(authSessions.userId, userId))).run();
    return true;
  }

  /** End every sign-in of a user except the one with this stored id. How many ended. */
  revokeOtherSessions(userId: number, keepId: string | null): number {
    const res = this.db
      .delete(authSessions)
      .where(keepId ? and(eq(authSessions.userId, userId), ne(authSessions.id, keepId)) : eq(authSessions.userId, userId))
      .run();
    return res.changes;
  }

  destroySession(token: string): void {
    this.db.delete(authSessions).where(eq(authSessions.id, sha256(token))).run();
  }

  /** The stored id of the session a cookie token belongs to. */
  sessionIdForToken(token: string): string {
    return sha256(token);
  }

  userForToken(token: string, ip?: string): AuthUser | null {
    const id = sha256(token);
    const row = this.db
      .select({ s: authSessions, u: users })
      .from(authSessions)
      .innerJoin(users, eq(users.id, authSessions.userId))
      .where(eq(authSessions.id, id))
      .get();
    if (!row) return null;
    if (new Date(row.s.expiresAt).getTime() < Date.now()) {
      this.db.delete(authSessions).where(eq(authSessions.id, id)).run();
      return null;
    }
    // Sliding expiry: touch at most every few minutes (also how "last active" stays current),
    // or straight away when it's used from a new address.
    const moved = !!ip && ip !== row.s.ip;
    if (moved || Date.now() - new Date(row.s.lastSeenAt).getTime() > 5 * 60_000) {
      const expiresAt = new Date(Date.now() + this.config.sessionDays * 86400_000).toISOString();
      this.db
        .update(authSessions)
        .set({ lastSeenAt: new Date().toISOString(), expiresAt, ...(ip ? { ip: ip.slice(0, 64) } : {}) })
        .where(eq(authSessions.id, id))
        .run();
    }
    return { id: row.u.id, username: row.u.username, isAdmin: row.u.isAdmin };
  }

  /** Optional passwordless sign-in via `tailscale serve` identity headers. */
  userForTailscale(req: FastifyRequest): AuthUser | null {
    if (!this.settings.get().trustTailscaleHeaders) return null;
    const login = req.headers['tailscale-user-login'];
    if (typeof login !== 'string' || !login) return null;
    // Only trust the header from the proxy that sets it: `tailscale serve` on this machine
    // (loopback), or a peer listed in TRUSTED_PROXIES (the Docker bridge it arrives through).
    if (!isTrustedPeer(req.socket.remoteAddress ?? '', this.config.trustedProxies)) return null;
    // The whole login must be the username. Matching only the part before the @ would let
    // anyone on the tailnet called admin@anywhere (a node shared with them is enough) in as
    // the local "admin".
    const u = this.db.select().from(users).where(eq(users.username, login)).get();
    return u ? { id: u.id, username: u.username, isAdmin: u.isAdmin } : null;
  }

  isSecure(req: FastifyRequest): boolean {
    if (this.config.cookieSecure === 'true') return true;
    if (this.config.cookieSecure === 'false') return false;
    const proto = req.headers['x-forwarded-proto'];
    const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '');
    return req.protocol === 'https' || proto === 'https' || host.endsWith('.ts.net');
  }

  setCookie(req: FastifyRequest, reply: FastifyReply, token: string, expiresAt: Date): void {
    reply.setCookie(COOKIE_NAME, token, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: this.isSecure(req),
      expires: expiresAt,
    });
  }

  findUser(username: string): User | undefined {
    return this.db.select().from(users).where(eq(users.username, username)).get();
  }
}

/** IPv4 dotted quad → 32-bit number, or null. */
function ipv4(s: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((n) => n > 255)) return null;
  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
}

/** Loopback, or an exact IP / IPv4 CIDR from `trusted`. IPv4-mapped IPv6 is unwrapped. */
export function isTrustedPeer(remote: string, trusted: readonly string[]): boolean {
  const ip = remote.startsWith('::ffff:') ? remote.slice(7) : remote;
  if (ip === '::1' || ip.startsWith('127.')) return ipv4(ip) !== null || ip === '::1';
  const n = ipv4(ip);
  for (const entry of trusted) {
    const [base, bitsRaw] = entry.split('/');
    if (bitsRaw === undefined) {
      if ((base!.startsWith('::ffff:') ? base!.slice(7) : base) === ip) return true;
      continue;
    }
    const b = ipv4(base!);
    const bits = Number(bitsRaw);
    if (n === null || b === null || !Number.isInteger(bits) || bits < 0 || bits > 32) continue;
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    if ((n & mask) === (b & mask)) return true;
  }
  return false;
}

export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

export function requireUser(req: FastifyRequest): AuthUser {
  if (!req.user) throw new HttpError(401, 'unauthorized', 'Sign in required');
  return req.user;
}

export function requireAdmin(req: FastifyRequest): AuthUser {
  const u = requireUser(req);
  if (!u.isAdmin) throw new HttpError(403, 'forbidden', 'Admin only');
  return u;
}
