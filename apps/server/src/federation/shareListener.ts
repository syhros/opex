/**
 * The sharing port: the only part of opex that a friend's server reaches over the internet
 * (through Tailscale Funnel, or a router port). It is a small reverse proxy to this server's
 * main port on loopback that lets through only what a linked server may do:
 *
 *  - POST /api/federation/accept       redeem an invite (the one-time code is the credential)
 *  - GET  /api/federation/ping         "is this the sharing port?" (no data)
 *  - GET  /api/stream/<32 hex>/…       stream capability URLs (an unguessable session id)
 *  - anything linkMayCall() allows, and only with a bearer token
 *
 * Nothing else is answered: no web app, no sign-in, no admin, no cookies. Request headers are
 * rebuilt from an allow-list, so a caller can't smuggle in cookies or Tailscale identity headers
 * (the main server trusts those from loopback, which is where this proxy connects from).
 */
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { linkMayCall } from './proxy';

const FORWARD_REQUEST = ['authorization', 'x-opex-remote-user-id', 'x-opex-remote-user-name', 'range', 'accept', 'accept-encoding', 'content-type', 'content-length', 'if-none-match', 'if-modified-since'];
const FORWARD_RESPONSE = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control', 'etag', 'last-modified', 'content-encoding', 'vary'];
const MAX_BODY = 1024 * 1024;
const STREAM_RE = /^\/api\/stream\/[a-f0-9]{32}\/[^?]+$/;

export function shareMayPass(method: string, path: string, hasBearer: boolean): boolean {
  if (path === '/api/federation/accept') return method === 'POST';
  if (path === '/api/federation/ping') return method === 'GET' || method === 'HEAD';
  if (STREAM_RE.test(path)) return method === 'GET' || method === 'HEAD';
  return hasBearer && linkMayCall(method, path);
}

export interface ShareListenerOptions {
  host: string;
  port: number;
  /** Where the main server listens on this machine. */
  upstreamPort: () => number;
  /** Serve HTTPS with this certificate (router mode); plain HTTP otherwise (Funnel adds TLS). */
  tls?: { key: string; cert: string };
  onError?: (err: Error) => void;
}

export class ShareListener {
  private server: http.Server | https.Server | null = null;

  constructor(private readonly opts: ShareListenerOptions) {}

  get port(): number | null {
    const a = this.server?.address() as AddressInfo | null | undefined;
    return a ? a.port : null;
  }

  async start(): Promise<void> {
    if (this.server) return;
    const handler = (req: http.IncomingMessage, res: http.ServerResponse) => this.handle(req, res);
    const server = this.opts.tls ? https.createServer({ key: this.opts.tls.key, cert: this.opts.tls.cert }, handler) : http.createServer(handler);
    server.headersTimeout = 20_000;
    server.requestTimeout = 0; // streams can run for hours
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.opts.port, this.opts.host, () => {
        server.off('error', reject);
        resolve();
      });
    });
    server.on('error', (err) => this.opts.onError?.(err));
    this.server = server;
  }

  async stop(): Promise<void> {
    const s = this.server;
    this.server = null;
    if (!s) return;
    await new Promise<void>((resolve) => {
      s.close(() => resolve());
      s.closeAllConnections?.();
    });
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const method = req.method ?? 'GET';
    const url = req.url ?? '/';
    const path = url.split('?')[0]!;
    const deny = (status: number, message: string) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ error: status === 404 ? 'not_found' : 'not_allowed', message }));
    };
    if (path.includes('..') || path.includes('\\') || path.includes('%2e') || path.includes('%2E')) return deny(400, 'Bad path');
    if (path === '/api/federation/ping') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      return res.end(JSON.stringify({ opex: true, sharing: true }));
    }
    const hasBearer = /^Bearer\s+\S+$/i.test(String(req.headers.authorization ?? ''));
    if (!shareMayPass(method, path, hasBearer)) return deny(404, 'Not available on the sharing port');
    const length = Number(req.headers['content-length'] ?? 0);
    if (length > MAX_BODY) return deny(413, 'Request too large');

    const headers: http.OutgoingHttpHeaders = { host: '127.0.0.1' };
    for (const h of FORWARD_REQUEST) {
      const v = req.headers[h];
      if (typeof v === 'string') headers[h] = v;
    }
    const upstream = http.request(
      { host: '127.0.0.1', port: this.opts.upstreamPort(), method, path: url, headers },
      (up) => {
        const out: http.OutgoingHttpHeaders = {};
        for (const h of FORWARD_RESPONSE) {
          const v = up.headers[h];
          if (v !== undefined) out[h] = v;
        }
        res.writeHead(up.statusCode ?? 502, out);
        up.pipe(res);
      },
    );
    upstream.on('error', () => {
      if (!res.headersSent) deny(502, 'opex isn’t answering');
      else res.destroy();
    });
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  }
}
