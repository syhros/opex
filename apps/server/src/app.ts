import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { LogController, type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { imageSrcSet, type ItemSummary } from '@opex/shared';
import { COOKIE_NAME, HttpError } from './auth/auth';
import type { Ctx } from './context';
import { adminRoutes } from './routes/admin';
import { userRoutes } from './routes/users';
import { sessionRoutes } from './routes/sessions';
import { backupRoutes } from './routes/backups';
import { usageRoutes } from './routes/usage';
import { introRoutes } from './routes/intros';
import { federationRoutes } from './routes/federation';
import { plexRoutes } from './routes/plex';
import { partyRoutes } from './routes/party';
import { linkMayCall, remoteProxyRoutes } from './federation/proxy';
import { linkForToken, shadowUser } from './federation/service';
import { authRoutes } from './routes/auth';
import { browseRoutes } from './routes/browse';
import { eventRoutes } from './routes/events';
import { imageRoutes } from './routes/images';
import { libraryRoutes } from './routes/libraries';
import { metadataRoutes } from './routes/metadata';
import { playbackRoutes } from './routes/playback';
import { offlineRoutes } from './routes/offline';
import { playlistRoutes } from './routes/playlists';
import { prefsRoutes } from './routes/prefs';
import { searchRoutes } from './routes/search';
import { setupRoutes } from './routes/setup';
import { stateRoutes } from './routes/state';
import { watchlistRoutes } from './routes/watchlist';
import { discoverRoutes } from './routes/discover';
import { downloadRoutes } from './routes/downloads';
import { getHome } from './services/browse';
import { isWithin } from './library/paths';
import { BASE_SECURITY_HEADERS, contentSecurityPolicy, hideLocalPaths, inlineScriptHashes, isCrossSiteWrite, newNonce, originOf } from './http/security';
import { ANILIST_IMAGE_ORIGIN } from './metadata/anime';

/** JSON that is safe inside an inline <script>: no "</script>", no HTML comment openers, no JS line separators. */

const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);
export function jsonForScript(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

const attr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

/** Preload tags matching exactly what Hero's <picture> will pick (same URLs, sizes and breakpoint). */
export function heroPreloads(item: ItemSummary | undefined): string[] {
  const img = item ? (item.backdrop ?? item.still ?? item.poster) : null;
  if (!item || !img) return [];
  const tag = (srcset: string, media?: string) =>
    `<link rel="preload" as="image" fetchpriority="high" imagesizes="100vw" imagesrcset="${attr(srcset)}"${media ? ` media="${media}"` : ''}>`;
  const wide = imageSrcSet(img.id, [640, 960, 1280, 1920]);
  if (item.poster && item.poster !== img) {
    return [tag(imageSrcSet(item.poster.id, [480, 640, 960, 1280]), '(max-width: 639px)'), tag(wide, '(min-width: 640px)')];
  }
  return [tag(wide)];
}

/** Routes reachable without a session. */
const PUBLIC_API = [
  /^\/api\/health$/,
  /^\/api\/setup\//,
  /^\/api\/auth\/login$/,
  /^\/api\/auth\/me$/,
  // Playback streams are authorised by their unguessable 128-bit session id
  // (capability URL), so native players / AirPlay that don't send cookies work.
  /^\/api\/stream\/[a-f0-9]{32}\//,
  // ffmpeg reading a file that is still downloading (loopback only, checked in the route).
  /^\/api\/internal\/partial\/[a-f0-9]{32}$/,
  // A friend's server redeeming an invite: the one-time code is the credential.
  /^\/api\/federation\/accept$/,
  // A friend's stream relayed through this server: same capability URL as a local stream.
  /^\/api\/remote\/\d+\/stream\/[a-f0-9]{32}\//,
];

export async function buildApp(ctx: Ctx): Promise<FastifyInstance> {
  const app = Fastify({
    loggerInstance: ctx.log.child({ mod: 'http' }) as unknown as FastifyBaseLogger,
    // Requests are logged once, at debug level, by the onResponse hook below.
    logController: new LogController({ disableRequestLogging: true }),
    // Proxy headers aren't trusted: req.ip is the connection's address, so a client can't pick
    // its own (X-Forwarded-For) to dodge the login limit. Behind `tailscale serve` every client
    // arrives from loopback and shares that limit. (Secure cookies read X-Forwarded-Proto in
    // AuthService.isSecure themselves.)
    trustProxy: false,
    bodyLimit: 2 * 1024 * 1024,
  });

  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
  await app.register(rateLimit, { global: false });

  app.decorateRequest('user', null);
  app.decorateRequest('federationLink', null);

  app.addHook('onRequest', async (req) => {
    const token = req.cookies[COOKIE_NAME];
    req.user = token ? ctx.auth.userForToken(token, req.ip) : null;
    if (!req.user) req.user = ctx.auth.userForTailscale(req);
    // A linked friend's server: its token, plus which of its people is asking.
    const bearer = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization ?? ''))?.[1];
    if (!req.user && bearer) {
      const link = linkForToken(ctx, bearer);
      if (link) {
        req.federationLink = link;
        const rid = String(req.headers['x-opex-remote-user-id'] ?? '');
        if (/^\d{1,12}$/.test(rid)) {
          let name = rid;
          try {
            name = decodeURIComponent(String(req.headers['x-opex-remote-user-name'] ?? rid)).slice(0, 64) || rid;
          } catch {
            /* keep the id */
          }
          req.user = shadowUser(ctx, link, rid, name);
        }
      }
    }
  });

  app.addHook('preHandler', async (req) => {
    const url = req.url.split('?')[0]!;
    const isApi = url.startsWith('/api/');
    const isImg = url.startsWith('/img/');
    if (!isApi && !isImg) return;
    if (isCrossSiteWrite(req)) throw new HttpError(403, 'cross_site', 'Changes must come from opex itself');
    if (req.federationLink) {
      // Linked servers only get browsing, playback, progress and artwork.
      if (!linkMayCall(req.method, url)) throw new HttpError(403, 'not_allowed', 'Not available to linked servers');
      if (url.startsWith('/api/federation/')) return;
    }
    if (PUBLIC_API.some((r) => r.test(url))) return;
    if (!req.user) throw new HttpError(401, 'unauthorized', 'Sign in required');
  });

  // A friend's server never learns where files live on this one's disks.
  app.addHook('preSerialization', async (req, _reply, payload) => {
    if (req.federationLink) hideLocalPaths(payload);
    return payload;
  });

  // Security headers. Pages get a Content-Security-Policy that allows the built index.html's
  // inline scripts by hash; the personalised Home shell adds its own nonce (set below).
  const dist0 = ctx.config.webDist;
  const pageScriptHashes =
    dist0 && fs.existsSync(path.join(dist0, 'index.html')) ? inlineScriptHashes(fs.readFileSync(path.join(dist0, 'index.html'), 'utf8')) : [];
  const tmdbImages = originOf(ctx.config.tmdbImageBase);
  // TMDB's posters, and AniList's covers for anime search results opex can't tie to TMDB.
  const imageOrigins = [...(tmdbImages ? [tmdbImages] : []), ANILIST_IMAGE_ORIGIN];
  const pageCsp = contentSecurityPolicy({ scriptHashes: pageScriptHashes, imageOrigins });
  app.addHook('onSend', async (_req, reply, payload) => {
    for (const [k, v] of Object.entries(BASE_SECURITY_HEADERS)) if (!reply.hasHeader(k)) reply.header(k, v);
    if (String(reply.getHeader('content-type') ?? '').startsWith('text/html')) {
      if (!reply.hasHeader('content-security-policy')) reply.header('Content-Security-Policy', pageCsp);
      reply.header('X-Frame-Options', 'SAMEORIGIN');
    }
    return payload;
  });

  // Compress JSON API responses (home rows, search, libraries are 10–100 KB) and the generated
  // home shell. Static files are
  // pre-compressed at build time; SSE, HLS segments, VTT and images are never touched here.
  app.addHook('onSend', async (req, reply, payload) => {
    if (typeof payload !== 'string' && !Buffer.isBuffer(payload)) return payload;
    const type = String(reply.getHeader('content-type') ?? '');
    if (!(type.startsWith('application/json') || type.startsWith('text/html')) || reply.getHeader('content-encoding')) return payload;
    const body = typeof payload === 'string' ? Buffer.from(payload) : payload;
    if (body.length < 1024) return payload;
    const accept = String(req.headers['accept-encoding'] ?? '');
    const enc = /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null;
    reply.header('vary', 'accept-encoding');
    if (!enc) return payload;
    // Off the main thread: a big response must not hold up every other request meanwhile.
    const out = enc === 'br' ? await brotli(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } }) : await gzip(body, { level: 6 });
    reply.header('content-encoding', enc);
    reply.removeHeader('content-length');
    return out;
  });

  app.addHook('onResponse', async (req, reply) => {
    const url = req.url.split('?')[0]!;
    if (url.startsWith('/api/stream/') || url.startsWith('/img/') || url === '/api/events') return;
    const ms = Math.round(reply.elapsedTime);
    // Slow pages are hard to pin down after the fact: anything over 1.5 s goes in the log.
    if (ms > 1500) req.log.warn({ method: req.method, url, status: reply.statusCode, ms }, 'slow request');
    else req.log.debug({ method: req.method, url, status: reply.statusCode, ms }, 'request');
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) {
      return reply.status(err.statusCode).send({ error: err.code, message: err.message, details: err.details });
    }
    if (err instanceof ZodError) {
      return reply.status(400).send({ error: 'validation', message: 'Invalid request', details: err.flatten() });
    }
    const e = err as { statusCode?: number; code?: string; message?: string };
    if (e.statusCode && e.statusCode < 500) {
      return reply.status(e.statusCode).send({ error: e.code ?? 'error', message: e.message ?? 'Error' });
    }
    req.log.error({ err }, 'unhandled error');
    return reply.status(500).send({ error: 'internal', message: 'Something went wrong' });
  });

  app.get('/api/health', async () => ({ ok: true, version: ctx.config.version, uptimeS: Math.round((Date.now() - ctx.startedAt) / 1000) }));

  await app.register(
    async (api) => {
      await setupRoutes(api, ctx);
      await authRoutes(api, ctx);
      await libraryRoutes(api, ctx);
      await browseRoutes(api, ctx);
      await searchRoutes(api, ctx);
      await stateRoutes(api, ctx);
      await watchlistRoutes(api, ctx);
      await discoverRoutes(api, ctx);
      await downloadRoutes(api, ctx);
      await playlistRoutes(api, ctx);
      await metadataRoutes(api, ctx);
      await adminRoutes(api, ctx);
      await userRoutes(api, ctx);
      await sessionRoutes(api, ctx);
      await backupRoutes(api, ctx);
      await usageRoutes(api, ctx);
      await introRoutes(api, ctx);
      await federationRoutes(api, ctx);
      await plexRoutes(api, ctx);
      await partyRoutes(api, ctx);
      await remoteProxyRoutes(api, ctx);
      await prefsRoutes(api, ctx);
      await eventRoutes(api, ctx);
      await playbackRoutes(api, ctx);
      await offlineRoutes(api, ctx);
    },
    { prefix: '/api' },
  );
  await imageRoutes(app, ctx);

  // Built PWA + SPA fallback.
  const dist = ctx.config.webDist;
  if (dist && fs.existsSync(path.join(dist, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: dist,
      wildcard: false,
      // "/" goes through the handler below, which can inline the signed-in user's Home data.
      index: false,
      // The web build writes .br/.gz siblings (apps/web/scripts/precompress.mjs).
      preCompressed: true,
      setHeaders(res, filePath) {
        if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.header('Cache-Control', 'public, max-age=31536000, immutable');
        } else if (filePath.endsWith('sw.js') || filePath.endsWith('index.html') || filePath.endsWith('.webmanifest')) {
          res.header('Cache-Control', 'no-cache');
        }
      },
    });
    app.get('/*', (req, reply) => {
      const url = req.url.split('?')[0]!;
      if (url.startsWith('/api/') || url.startsWith('/img/')) {
        return reply.status(404).send({ error: 'not_found', message: 'Not found' });
      }
      // (Fastify has already refused malformed escapes with a 400.)
      const file = path.join(dist, decodeURIComponent(url));
      if (url !== '/' && isWithin(dist, file) && fs.existsSync(file) && fs.statSync(file).isFile()) {
        return reply.sendFile(path.relative(dist, file));
      }
      if (url === '/') {
        const nonce = newNonce();
        const html = homeShell(req.user?.id ?? null, nonce);
        if (html) {
          // Personalised: never shared, never reused for someone else.
          reply.header('Cache-Control', 'private, no-cache');
          reply.header('Vary', 'Cookie');
          reply.header('Content-Security-Policy', contentSecurityPolicy({ scriptHashes: pageScriptHashes, nonce, imageOrigins }));
          return reply.type('text/html; charset=utf-8').send(html);
        }
      }
      reply.header('Cache-Control', 'no-cache');
      return reply.sendFile('index.html');
    });

    /**
     * index.html for "/" with the user's Home rows inlined and the first hero image preloaded,
     * so the largest image starts downloading with the HTML instead of after JS → API → render.
     * The service worker's cached shell skips this and the client simply fetches /api/home.
     */
    const template = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
    const homeShell = (userId: number | null, nonce: string): string | null => {
      if (userId == null || !ctx.settings.setupComplete()) return null;
      try {
        const home = getHome(ctx, userId);
        const head = [`<script nonce="${nonce}">window.__OPEX_HOME__=${jsonForScript(home)}</script>`, ...heroPreloads(home.hero[0])];
        return template.replace('</head>', `${head.join('')}</head>`);
      } catch (err) {
        ctx.log.warn({ err }, 'home shell: falling back to the plain index.html');
        return null;
      }
    };
  } else {
    app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: 'not_found', message: 'Not found' }));
  }

  return app;
}
