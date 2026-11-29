/**
 * Requests to a friend's server. Tailscale Funnel addresses have a normal certificate, so plain
 * fetch works. A router share uses a self-signed certificate: we trust exactly that certificate
 * (pinned by its SHA-256 fingerprint from the invite) and nothing else.
 */
import crypto from 'node:crypto';
import https from 'node:https';
import { Readable } from 'node:stream';
import tls from 'node:tls';

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const fp256 = (der: Buffer) => crypto.createHash('sha256').update(der).digest('base64url');

/** Fetch the server's certificate and check it against the invite's fingerprint. */
export function fetchPinnedCert(url: string, fingerprint: string): Promise<string> {
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const sock = tls.connect({ host: u.hostname, port: Number(u.port || 443), servername: /^\d+\.\d+\.\d+\.\d+$/.test(u.hostname) ? undefined : u.hostname, rejectUnauthorized: false, timeout: 10_000 }, () => {
      const peer = sock.getPeerCertificate(false);
      sock.end();
      if (!peer?.raw) return reject(new Error('Their server sent no certificate'));
      if (fp256(peer.raw) !== fingerprint) return reject(new Error('Their server’s certificate doesn’t match the invite: it may not be their server'));
      resolve(`-----BEGIN CERTIFICATE-----\n${peer.raw.toString('base64').replace(/(.{64})/g, '$1\n').replace(/\n$/, '')}\n-----END CERTIFICATE-----\n`);
    });
    sock.on('timeout', () => sock.destroy(new Error('timed out')));
    sock.on('error', (err) => reject(new Error(`Couldn’t reach ${u.host}: ${err.message}`)));
  });
}

/** fetch() that only accepts the given certificate. */
export function pinnedFetch(certPem: string): FetchLike {
  const pin = fp256(Buffer.from(certPem.replace(/-----[^-]+-----|\s/g, ''), 'base64'));
  return (url, init = {}) =>
    new Promise((resolve, reject) => {
      const headers: Record<string, string> = {};
      new Headers(init.headers).forEach((v, k) => (headers[k] = v));
      const req = https.request(
        url,
        {
          method: init.method ?? 'GET',
          headers,
          ca: certPem,
          // The chain is checked against the pinned certificate; the name may change (a new DNS
          // name for the same server), so compare the certificate itself instead of the host.
          checkServerIdentity: (_host, cert) => (cert.raw && fp256(cert.raw) === pin ? undefined : new Error('certificate changed')),
          signal: init.signal ?? undefined,
        },
        (res) => {
          const h = new Headers();
          for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) h.set(k, Array.isArray(v) ? v.join(', ') : v);
          const status = res.statusCode ?? 502;
          const body = status === 204 || status === 304 || init.method === 'HEAD' ? null : (Readable.toWeb(res) as ReadableStream);
          resolve(new Response(body, { status, headers: h }));
        },
      );
      req.on('error', reject);
      if (typeof init.body === 'string') req.write(init.body);
      req.end();
    });
}

/** The right fetch for a friend's server: pinned when it uses a self-signed certificate. */
export function fetchForRemote(remote: { certPem: string | null }, fallback: FetchLike = fetch): FetchLike {
  return remote.certPem ? pinnedFetch(remote.certPem) : fallback;
}
