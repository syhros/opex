/**
 * Who can open an address: anyone ('public'), devices on your Tailscale network ('tailnet'), or
 * only this computer and the network it's on ('local': localhost, 192.168.x.x, a bare machine
 * name). Links you hand to other people (Watch together rooms) are only built from addresses
 * that reach past 'local'.
 */
export type Reach = 'public' | 'tailnet' | 'local';

function ipv4(host: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => n <= 255) ? parts : null;
}

/** Null when it isn't an http(s) address at all. */
export function addressReach(address: string): Reach | null {
  let u: URL;
  try {
    u = new URL(address.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return null;
  const v4 = ipv4(host);
  if (v4) {
    const [a, b] = v4 as [number, number, number, number];
    if (a === 100 && b >= 64 && b <= 127) return 'tailnet'; // Tailscale's 100.64.0.0/10
    if (a === 127 || a === 10 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return 'local';
    return 'public';
  }
  if (host.includes(':')) {
    // IPv6: loopback, unique-local (fc00::/7) and link-local (fe80::/10) stay local.
    if (host === '::1' || host === '::' || /^f[cd]/.test(host) || /^fe[89ab]/.test(host)) return 'local';
    return 'public';
  }
  if (host.endsWith('.ts.net')) return 'tailnet';
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.lan') || host.endsWith('.home.arpa') || host.endsWith('.internal')) return 'local';
  // A bare machine name ("my-pc") only resolves on its own network.
  if (!host.includes('.')) return 'local';
  return 'public';
}

/**
 * The address to put in links for other people: your own address when it's set and reaches past
 * this network, else the Tailscale one (Remote access). Null when there's neither.
 */
export function shareableBase(opts: { publicUrl?: string | null; tailnetUrl?: string | null }): { base: string; reach: 'public' | 'tailnet' } | null {
  for (const candidate of [opts.publicUrl, opts.tailnetUrl]) {
    if (!candidate) continue;
    const reach = addressReach(candidate);
    if (reach === 'public' || reach === 'tailnet') return { base: candidate.trim().replace(/\/+$/, ''), reach };
  }
  return null;
}

/** A Watch together room's link, or nulls when nobody off this network could open it. */
export function partyInviteUrl(code: string, opts: { publicUrl?: string | null; tailnetUrl?: string | null }): { url: string | null; reach: 'public' | 'tailnet' | null } {
  const b = shareableBase(opts);
  return b ? { url: `${b.base}/party/${encodeURIComponent(code)}`, reach: b.reach } : { url: null, reach: null };
}
