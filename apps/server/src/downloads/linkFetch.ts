/**
 * Following a release's download link to its magnet or .torrent.
 *
 * The link (and every redirect after it) comes from an indexer's search result, so it can name
 * any address: this machine, the router, the tailnet, a cloud metadata service. Hops on the
 * indexer manager's own origin (often localhost) are trusted; any other hop must connect to a
 * public address. The check runs on the address actually connected to, so a name that resolves
 * differently the second time (DNS rebinding) can't slip past it. Bodies are capped as they
 * arrive, not after they've all been read into memory.
 */
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

const PRIVATE = new net.BlockList();
for (const [addr, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // carrier-grade NAT, and Tailscale
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local, cloud metadata
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3], // multicast and reserved
] as const) {
  PRIVATE.addSubnet(addr, bits, 'ipv4');
}
for (const [addr, bits] of [
  ['::', 127], // unspecified and loopback
  ['fc00::', 7], // unique local (Tailscale too)
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  PRIVATE.addSubnet(addr, bits, 'ipv6');
}

/** Whether an address is out on the internet (not this machine, the LAN, a tailnet…). */
export function isPublicAddress(ip: string): boolean {
  const v4 = /^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (v4) return net.isIPv4(v4) && !PRIVATE.check(v4, 'ipv4');
  // IPv4 inside NAT64 (64:ff9b::/96) is judged as the IPv4 it carries.
  const nat64 = /^64:ff9b::(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (nat64) return isPublicAddress(nat64);
  return net.isIPv6(ip) && !PRIVATE.check(ip, 'ipv6');
}

export interface LinkPolicy {
  /** Hops on this origin are the indexer manager itself: any address, and these headers. */
  trusted: (url: URL) => boolean;
  headers: (url: URL) => Record<string, string>;
  /** Where other hops may connect. Tests can widen it; the default is public addresses only. */
  allowAddress?: (ip: string) => boolean;
  fail: (message: string, status?: number) => Error;
  /** Words for a failure to connect at all (refused, timed out). */
  describe?: (err: unknown) => string;
  maxBytes?: number;
  timeoutMs?: number;
  maxHops?: number;
}

interface Hop {
  status: number;
  location: string | null;
  body: Buffer | null;
}

function get(url: URL, policy: LinkPolicy, trusted: boolean): Promise<Hop> {
  const allow = policy.allowAddress ?? isPublicAddress;
  const maxBytes = policy.maxBytes ?? 20 * 1024 * 1024;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  // Literal addresses never reach `lookup`, so they're judged here.
  if (!trusted && net.isIP(host) && !allow(host)) return Promise.reject(policy.fail('That download link points at a private address'));
  const lookup: net.LookupFunction = (hostname, options, cb) => {
    dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
      if (err) return cb(err, '', 4);
      const list = addrs as dns.LookupAddress[];
      if (!trusted && (!list.length || list.some((a) => !allow(a.address)))) {
        return cb(policy.fail('That download link points at a private address'), '', 4);
      }
      if ((options as dns.LookupOptions).all) return (cb as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, list);
      cb(null, list[0]!.address, list[0]!.family);
    });
  };
  const lib = url.protocol === 'https:' ? https : http;
  return new Promise<Hop>((resolve, reject) => {
    const req = lib.get(url, { headers: policy.headers(url), lookup, signal: AbortSignal.timeout(policy.timeoutMs ?? 30_000) }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        res.resume();
        return resolve({ status, location: res.headers.location ?? null, body: null });
      }
      if (status < 200 || status >= 300) {
        res.resume();
        return resolve({ status, location: null, body: null });
      }
      const tooBig = () => {
        req.destroy();
        reject(policy.fail('That torrent file is too big'));
      };
      if (Number(res.headers['content-length'] ?? 0) > maxBytes) return tooBig();
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > maxBytes) return tooBig();
        chunks.push(c);
      });
      res.on('end', () => resolve({ status, location: null, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('error', reject);
  });
}

/** Follow a release link (and up to a few redirects) to a magnet link or a .torrent file. */
export async function fetchTorrentLink(downloadUrl: string, given: LinkPolicy): Promise<{ magnet: string } | { torrent: Buffer }> {
  // Our own refusals pass through as they are; anything else (refused, timed out) is described.
  const ours = new WeakSet<Error>();
  const policy: LinkPolicy = {
    ...given,
    fail: (message, status) => {
      const e = given.fail(message, status);
      ours.add(e);
      return e;
    },
  };
  let link = downloadUrl;
  for (let hop = 0; hop < (policy.maxHops ?? 4); hop++) {
    if (link.startsWith('magnet:')) return { magnet: link };
    let url: URL;
    try {
      url = new URL(link);
    } catch {
      throw policy.fail('The indexer sent a download link that isn’t a web address');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw policy.fail('The indexer sent a download link that isn’t a web address');
    const res = await get(url, policy, policy.trusted(url)).catch((err: unknown) => {
      if (err instanceof Error && ours.has(err)) throw err;
      throw given.fail(given.describe ? given.describe(err) : `The indexer: ${(err as Error).message}`);
    });
    if (res.status >= 300 && res.status < 400) {
      if (!res.location) throw policy.fail('The indexer sent an empty redirect');
      link = new URL(res.location, url).toString();
      continue;
    }
    if (!res.body) throw policy.fail(`The indexer answered ${res.status} for the torrent`, res.status);
    return { torrent: res.body };
  }
  throw policy.fail('Too many redirects fetching the torrent');
}
