/**
 * The setup code. Until the first account exists, anyone who can reach a fresh server could
 * create its admin account, so doing that from another device needs a one-time code. opex
 * prints the code in its log and writes it to <data>/setup-code.txt (readable only by the
 * account opex runs as). A browser on the server itself, talking to it directly, doesn't need
 * it: that's the Windows app's "Open opex" and `./opex` on a desktop.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyRequest } from 'fastify';
import type { Logger } from 'pino';

/** No 0/O, 1/I/L: easy to read out of a log. */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const LENGTH = 12; // ~59 bits; creating the admin is also rate limited
export const SETUP_CODE_FILE = 'setup-code.txt';

export function newSetupCode(): string {
  let out = '';
  // Rejection sampling: 248 is the largest multiple of 31 under 256, so every letter is equally likely.
  while (out.length < LENGTH) for (const b of crypto.randomBytes(16)) if (b < 248 && out.length < LENGTH) out += ALPHABET[b % ALPHABET.length];
  return `${out.slice(0, 4)}-${out.slice(4, 8)}-${out.slice(8)}`;
}

const normalise = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

export function setupCodeMatches(expected: string, given: string | undefined): boolean {
  if (!given) return false;
  const a = Buffer.from(normalise(expected));
  const b = Buffer.from(normalise(given));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Headers a proxy in front of opex adds (tailscale serve, Funnel, nginx, Caddy, Traefik…). */
const PROXY_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip', 'forwarded', 'via', 'tailscale-user-login', 'tailscale-funnel-request'];

/**
 * A browser on this machine talking to opex directly, so no code is needed. Proxies on this
 * machine also connect from loopback, so anything that came through one (it added one of the
 * headers above) still needs the code. Docker's published ports arrive from the bridge, not
 * loopback, so they need it too.
 */
export function isDirectLocal(req: FastifyRequest): boolean {
  const remote = req.socket.remoteAddress ?? '';
  const ip = remote.startsWith('::ffff:') ? remote.slice(7) : remote;
  if (ip !== '::1' && !/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip)) return false;
  return !PROXY_HEADERS.some((h) => req.headers[h] !== undefined);
}

/** Holds the current code; made when first needed, gone once the admin exists. */
export class SetupCode {
  private code: string | null = null;

  constructor(
    private readonly dataDir: string,
    private readonly log: Logger,
  ) {}

  get file(): string {
    return path.join(this.dataDir, SETUP_CODE_FILE);
  }

  current(): string {
    if (this.code) return this.code;
    this.code = newSetupCode();
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.writeFileSync(this.file, `${this.code}\n`, { mode: 0o600 });
    } catch (err) {
      this.log.warn({ err }, 'could not write the setup code file');
    }
    this.log.warn(
      `First run: to create the admin account from another device, enter the setup code ${this.code} (also saved in ${this.file}).`,
    );
    return this.code;
  }

  /** The admin exists: the code is no longer needed anywhere. */
  clear(): void {
    this.code = null;
    fs.rmSync(this.file, { force: true });
  }
}
