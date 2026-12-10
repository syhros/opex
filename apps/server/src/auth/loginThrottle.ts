import net from 'node:net';

/**
 * The rate-limit key for an address. One IPv6 connection usually has a whole /64 to pick
 * addresses from, so limiting each address alone would limit nothing: IPv6 is keyed by its
 * first 64 bits. IPv4 (and IPv4 written as IPv6) is keyed by the address.
 */
export function ipKey(ip: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1]!;
  if (!net.isIPv6(ip)) return ip;
  const [head, tail = ''] = ip.split('%')[0]!.toLowerCase().split('::') as [string, string?];
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

/**
 * Failed sign-ins per username, across every address. The per-address limit stops one machine;
 * this stops many machines (or many IPv6 addresses) taking turns at one account. After `max`
 * failures in `windowMs` that username is refused until the window passes; signing in resets it.
 */
export class LoginThrottle {
  private readonly fails = new Map<string, { count: number; since: number }>();

  constructor(
    private readonly max = 20,
    private readonly windowMs = 15 * 60_000,
    private readonly now: () => number = Date.now,
    private readonly maxNames = 10_000,
  ) {}

  /** Seconds until this username may try again, or null if it may now. */
  retryAfter(username: string): number | null {
    const e = this.fails.get(username.toLowerCase());
    if (!e || e.count < this.max) return null;
    const left = e.since + this.windowMs - this.now();
    if (left <= 0) {
      this.fails.delete(username.toLowerCase());
      return null;
    }
    return Math.ceil(left / 1000);
  }

  failed(username: string): void {
    const key = username.toLowerCase();
    const t = this.now();
    const e = this.fails.get(key);
    if (e && t - e.since < this.windowMs) {
      e.count++;
      return;
    }
    // Made-up usernames mustn't grow this without end: drop expired entries, then the oldest.
    if (this.fails.size >= this.maxNames) {
      for (const [k, v] of this.fails) if (t - v.since >= this.windowMs) this.fails.delete(k);
      if (this.fails.size >= this.maxNames) this.fails.delete(this.fails.keys().next().value!);
    }
    this.fails.delete(key);
    this.fails.set(key, { count: 1, since: t });
  }

  succeeded(username: string): void {
    this.fails.delete(username.toLowerCase());
  }
}
