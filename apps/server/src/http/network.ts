import net from 'node:net';

function normalise(ip: string): string {
  const a = ip.trim().toLowerCase();
  return a.startsWith('::ffff:') && net.isIPv4(a.slice(7)) ? a.slice(7) : a;
}

/** Tailscale's own addresses: 100.64.0.0/10 (CGNAT space) and fd7a:115c:a1e0::/48. */
export function isTailnetAddress(ip: string | undefined | null): boolean {
  if (!ip) return false;
  const a = normalise(ip);
  if (net.isIPv4(a)) {
    const [p, q] = a.split('.').map(Number) as [number, number];
    return p === 100 && q >= 64 && q <= 127;
  }
  return net.isIPv6(a) && /^fd7a:115c:a1e0:/.test(a);
}

/**
 * True for an address on this machine or the home network: loopback, private IPv4 (10/8,
 * 172.16/12, 192.168/16), link-local, and IPv6 ULA and link-local. Viewers there get Original
 * quality by default rather than a guessed bitrate. Tailscale addresses are not counted: a
 * phone on mobile data reaches a home server over the tailnet, so Auto measures the link.
 */
export function isLocalAddress(ip: string | undefined | null): boolean {
  if (!ip) return false;
  const a = normalise(ip);
  if (isTailnetAddress(a)) return false;
  if (net.isIPv4(a)) {
    const [p, q] = a.split('.').map(Number) as [number, number];
    return p === 127 || p === 10 || (p === 172 && q >= 16 && q <= 31) || (p === 192 && q === 168) || (p === 169 && q === 254);
  }
  if (net.isIPv6(a)) return a === '::1' || /^f[cd][0-9a-f]{2}:/.test(a) || /^fe[89ab][0-9a-f]:/.test(a);
  return false;
}

/**
 * Whether a viewer is on this machine or the home network, for picking Original by default.
 * `tailscale serve` hands requests on from loopback, so a *.ts.net host means the viewer came
 * over Tailscale (from anywhere) even though the address looks local.
 */
export function isLocalViewer(ip: string | undefined | null, host: string | undefined | null): boolean {
  const h = String(host ?? '').toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
  if (h.endsWith('.ts.net')) return false;
  return isLocalAddress(ip);
}
