/**
 * Watching a friend's server through this one: /api/remote/:serverId/<path> is forwarded to the
 * friend's /api/<path> (or /img/<id>) with this server's token and the signed-in person's id.
 * Same origin for the browser, so no CSP or CORS changes; the friend's server does the
 * transcoding and this one only relays bytes (Range included).
 */
import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { HttpError, requireUser } from '../auth/auth';
import type { Ctx } from '../context';
import { fetchForRemote } from './remoteFetch';
import { getRemote, getRemoteFor, noteRemoteResult, unreachable } from './service';
import { markRemoteWatchlist } from '../services/remoteWatchlist';
import { forgetJoinedHome } from '../services/joined';

/**
 * What a linked server's people may do on this server: browse, play, keep their place, and
 * fetch artwork. Admin, setup, settings, downloads, uploads and everything else are refused.
 * Paths are relative to /api (or /img for images).
 */
const LINK_ALLOWED: [string, RegExp][] = [
  ['GET', /^\/api\/home$/],
  ['GET', /^\/api\/libraries$/],
  ['GET', /^\/api\/libraries\/\d+(\/items)?$/],
  ['GET', /^\/api\/items\/\d+(\/(similar|seasons|episodes|next))?$/],
  ['GET', /^\/api\/people\/\d+$/],
  ['GET', /^\/api\/search$/],
  ['GET', /^\/api\/continue$/],
  ['DELETE', /^\/api\/continue\/\d+$/],
  ['POST', /^\/api\/progress$/],
  ['POST', /^\/api\/items\/\d+\/watched$/],
  ['POST', /^\/api\/playback\/sessions$/],
  ['GET', /^\/api\/playback\/sessions\/[a-f0-9]{32}$/],
  ['DELETE', /^\/api\/playback\/sessions\/[a-f0-9]{32}$/],
  ['POST', /^\/api\/playback\/sessions\/[a-f0-9]{32}\/(stop|ping|subtitle-sync)$/],
  ['GET', /^\/api\/playback\/bandwidth$/],
  ['GET', /^\/api\/stream\/[a-f0-9]{32}\/.+$/],
  ['GET', /^\/api\/files\/\d+\/trickplay\/\d{1,5}\.jpg$/],
  ['GET', /^\/api\/federation\/info$/],
  ['GET', /^\/api\/federation\/speedtest$/],
  ['POST', /^\/api\/federation\/leave$/],
  ['GET', /^\/img\/\d+$/],
];

export function linkMayCall(method: string, path: string): boolean {
  const m = method === 'HEAD' ? 'GET' : method;
  return LINK_ALLOWED.some(([verb, re]) => verb === m && re.test(path));
}

/** URL fields in a playback session that point at the friend's server: re-pointed through ours. */
const URL_KEYS = new Set(['url', 'vttUrl', 'assUrl', 'fontsUrl', 'urlTemplate']);

export function rewriteUrls(value: unknown, prefix: string): unknown {
  if (Array.isArray(value)) return value.map((v) => rewriteUrls(v, prefix));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = URL_KEYS.has(k) && typeof v === 'string' && v.startsWith('/api/') ? `${prefix}${v.slice(4)}` : rewriteUrls(v, prefix);
    }
    return out;
  }
  return value;
}

// content-type isn't passed as it comes: see safeRemoteType.
const PASS_RESPONSE = ['content-length', 'content-range', 'accept-ranges', 'cache-control', 'etag', 'last-modified'];

/**
 * What a friend's server may say its response is. Everything it sends is served from this
 * server's origin, so a type a browser would run (HTML, SVG, JavaScript, XML) would let that
 * server script your opex as you. Only the kinds opex itself serves get through; anything else
 * becomes a download.
 */
const SAFE_REMOTE_TYPE =
  /^(?:(?:video|audio|font)\/[\w.+-]+|image\/(?:jpeg|png|webp|avif|gif)|application\/(?:json|octet-stream|vnd\.apple\.mpegurl|x-mpegurl|mp4|font-[\w-]+)|text\/(?:vtt|x-ssa))$/i;

export function safeRemoteType(type: string | null): string {
  const t = (type ?? '').trim();
  const essence = t.split(';')[0]!.trim();
  return SAFE_REMOTE_TYPE.test(essence) ? t : 'application/octet-stream';
}

/** On every proxied answer that isn't JSON: nothing in it may run, even opened as a page. */
const REMOTE_CSP = "sandbox; default-src 'none'";

/** How long a friend's server has to start answering (ms): anything but a stream, and a stream. */
export const proxyWaits = { answer: 20_000, stream: 100_000 };

const params = z.object({ serverId: z.coerce.number().int().positive(), '*': z.string().max(2000) });

export async function remoteProxyRoutes(app: FastifyInstance, ctx: Ctx, fetchImpl: typeof fetch = fetch): Promise<void> {
  const handler = async (req: FastifyRequest, reply: FastifyReply) => {
    const { serverId, '*': rest } = params.parse(req.params);
    // Stream URLs are capabilities (the friend's 128-bit session id), like local ones, so native
    // players and AirPlay can fetch them without a cookie; everything else needs a signed-in user.
    const isStream = /^stream\/[a-f0-9]{32}\//.test(rest);
    const user = isStream ? null : requireUser(req);
    if (rest.includes('..') || rest.includes('\\')) throw new HttpError(400, 'bad_path', 'Bad path');
    const target = rest.startsWith('img/') ? `/${rest}` : `/api/${rest}`;
    if (!linkMayCall(req.method, target)) throw new HttpError(403, 'not_allowed', 'That isn’t available on a friend’s server');
    const remote = user ? getRemoteFor(ctx, user.id, serverId) : getRemote(ctx, serverId);
    const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';

    const headers: Record<string, string> = { authorization: `Bearer ${remote.token}` };
    if (user) {
      headers['x-opex-remote-user-id'] = String(user.id);
      headers['x-opex-remote-user-name'] = encodeURIComponent(user.username);
    }
    for (const h of ['range', 'accept', 'if-none-match', 'if-modified-since']) {
      const v = req.headers[h];
      if (typeof v === 'string') headers[h] = v;
    }
    let body: string | undefined;
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.body !== undefined && req.body !== null) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(req.body);
    }

    const abort = new AbortController();
    req.raw.on('close', () => {
      if (!reply.raw.writableEnded) abort.abort();
    });
    // A friend's server that takes the connection and then says nothing would otherwise hold
    // the request for as long as the browser waits (finding #51). Their stream may itself wait
    // up to 90 s for a segment, so streams get longer. Once the answer starts, no limit.
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      abort.abort();
    }, isStream ? proxyWaits.stream : proxyWaits.answer);
    let res: Response;
    try {
      res = await fetchForRemote(remote, fetchImpl)(`${remote.url}${target}${qs}`, { method: req.method, headers, body, signal: abort.signal, redirect: 'manual' });
    } catch (err) {
      noteRemoteResult(ctx, serverId, timedOut ? 'Unreachable: no answer in time' : unreachable(err));
      if (timedOut) throw new HttpError(504, 'friend_timeout', `${remote.name} didn’t answer in time`);
      throw new HttpError(502, 'friend_unreachable', `${remote.name} isn’t reachable right now`);
    } finally {
      clearTimeout(timer);
    }
    noteRemoteResult(ctx, serverId, res.status === 401 || res.status === 403 ? 'Your access was removed by their server' : null);
    // Progress, watched or Continue Watching changed there: the joined Home asks again.
    if (user && req.method !== 'GET' && req.method !== 'HEAD') forgetJoinedHome(user.id);

    reply.status(res.status);
    for (const h of PASS_RESPONSE) {
      const v = res.headers.get(h);
      if (v) reply.header(h, v);
    }
    // fetch has already decompressed the body, so a compressed length no longer applies.
    if (res.headers.get('content-encoding')) reply.removeHeader('content-length');
    const type = safeRemoteType(res.headers.get('content-type'));
    reply.header('content-type', type);
    if (type.startsWith('application/json')) {
      let json = (await res.json().catch(() => null)) as unknown;
      reply.removeHeader('content-length');
      // Whether their titles are on your watchlist is kept here, not on their server.
      if (user && res.ok && req.method === 'GET') json = markRemoteWatchlist(ctx, user.id, serverId, json);
      return reply.send(rewriteUrls(json, `/api/remote/${serverId}`));
    }
    if (!res.body) return reply.send();
    // The friend's server already compressed nothing that matters here (media, images, playlists).
    reply.header('x-opex-via', 'friend');
    reply.header('content-security-policy', REMOTE_CSP);
    if (type === 'application/octet-stream') reply.header('content-disposition', 'attachment');
    return reply.send(Readable.fromWeb(res.body as WebReadableStream));
  };
  app.route({ method: ['GET', 'HEAD', 'POST', 'DELETE'], url: '/remote/:serverId/*', handler });
}
