/**
 * TRUSTED_PROXIES: the peers whose Tailscale identity headers opex believes (loopback always).
 *
 * In Docker, `tailscale serve` on the host reaches the container through the published port,
 * so its requests arrive from the bridge's gateway address. Trusting the whole private Docker
 * range for that would also trust every other container (a torrent client, an *arr app), any
 * of which could then sign in as anyone by sending the header. The `gateway` entry trusts that
 * one address instead: the container's default gateway, read from /proc/net/route.
 *
 * PUBLISHED_BIND is the address Docker publishes opex's port on (docker-compose passes
 * OPEX_BIND). When that isn't loopback, LAN traffic can arrive through the gateway too (the
 * userland proxy, Docker Desktop), so only loopback stays trusted.
 */
import fs from 'node:fs';

/** The IPv4 default gateway from the contents of /proc/net/route, or null. */
export function defaultGatewayFromRoute(table: string): string | null {
  for (const line of table.split('\n').slice(1)) {
    const cols = line.trim().split(/\s+/);
    // Iface Destination Gateway Flags … ; the default route has destination 00000000.
    if (cols.length < 3 || cols[1] !== '00000000' || !/^[0-9A-Fa-f]{8}$/.test(cols[2]!)) continue;
    const n = parseInt(cols[2]!, 16);
    if (!n) continue;
    // Little-endian hex: 0101A8C0 is 192.168.1.1.
    return [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff].join('.');
  }
  return null;
}

function readRouteTable(): string {
  try {
    return fs.readFileSync('/proc/net/route', 'utf8');
  } catch {
    return '';
  }
}

const isLoopbackBind = (bind: string) => bind === 'localhost' || bind === '::1' || bind.startsWith('127.');

export interface TrustedProxySetup {
  proxies: string[];
  warnings: string[];
}

export function resolveTrustedProxies(
  raw: string,
  publishedBind: string | undefined,
  readRoute: () => string = readRouteTable,
): TrustedProxySetup {
  const warnings: string[] = [];
  let proxies: string[] = [];
  for (const entry of raw.split(/[;,\s]+/).map((s) => s.trim()).filter(Boolean)) {
    if (entry.toLowerCase() !== 'gateway') {
      proxies.push(entry);
      continue;
    }
    const gw = defaultGatewayFromRoute(readRoute());
    if (gw) proxies.push(gw);
    else warnings.push('TRUSTED_PROXIES has "gateway" but no default gateway was found; only loopback is trusted');
  }
  if (proxies.length && publishedBind && !isLoopbackBind(publishedBind.trim())) {
    warnings.push(
      `opex's port is published on ${publishedBind}, so other devices' requests can arrive through the Docker bridge: ignoring TRUSTED_PROXIES (${proxies.join(', ')}) and trusting Tailscale headers from loopback only`,
    );
    proxies = [];
  }
  return { proxies, warnings };
}
