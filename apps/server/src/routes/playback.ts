import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createSessionSchema, isAssCodec, isTextSubtitle, normalizeContainer, subtitleTimingSchema } from '@opex/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { HttpError, requireUser } from '../auth/auth';
import { parseRange } from '../http/range';
import { users } from '../db/schema';
import { isLocalViewer } from '../http/network';
import type { Ctx } from '../context';
import { streamToProbed, type Session } from '../playback/manager';
import { syncSubtitle } from '../playback/subsync';
import { setTiming } from '../services/subtitleTiming';
import { ensureAss, ensureFonts, ensureVtt, ensureVttChunk, fontsDir, hasFullVtt, SUB_CHUNK_S, subtitlePlaylist, withTimestampMap } from '../playback/subtitles';
import { UnreadableError } from '../playback/transcoder';

const sidParams = z.object({ sid: z.string().regex(/^[a-f0-9]{32}$/) });
const segParams = sidParams.extend({ n: z.coerce.number().int().min(0) });
const subParams = sidParams.extend({ streamId: z.coerce.number().int().positive() });
const syncBody = z.object({ streamId: z.number().int().positive(), positionS: z.number().min(0).max(1e6) });

const MIME: Record<string, string> = {
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  ts: 'video/mp2t',
  avi: 'video/x-msvideo',
  other: 'application/octet-stream',
};

export async function playbackRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const pm = ctx.playback;

  const getSession = (sid: string): Session => {
    const s = pm.get(sid);
    if (!s) throw new HttpError(404, 'session_not_found', 'Playback session not found or expired');
    pm.touch(s);
    return s;
  };

  // ── Session lifecycle (cookie auth) ─────────────────────────────────────
  app.post('/playback/sessions', async (req) => {
    const user = requireUser(req);
    const input = createSessionSchema.parse(req.body);
    // A friend's server calls over loopback, so only our own viewers count as local.
    const link = req.federationLink;
    const viewer = link ? `${ctx.db.select({ n: users.displayName }).from(users).where(eq(users.id, user.id)).get()?.n ?? 'Friend'} · ${link.name}` : user.username;
    return pm.createSession(user, input, String(req.headers['user-agent'] ?? 'unknown').slice(0, 200), {
      viewer,
      localNetwork: !link && isLocalViewer(req.ip, String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '')),
    });
  });

  app.get('/playback/sessions/:sid', async (req) => {
    const user = requireUser(req);
    const { sid } = sidParams.parse(req.params);
    const s = getSession(sid);
    if (s.userId !== user.id) throw new HttpError(404, 'session_not_found', 'Playback session not found');
    return pm.describe(s, user.id);
  });

  const stop = async (req: FastifyRequest) => {
    const user = requireUser(req);
    const { sid } = sidParams.parse(req.params);
    return { stopped: pm.stopForUser(sid, user.id, 'client-stop') };
  };
  app.delete('/playback/sessions/:sid', stop);
  // navigator.sendBeacon can only POST.
  app.post('/playback/sessions/:sid/stop', stop);

  app.post('/playback/sessions/:sid/ping', async (req) => {
    const user = requireUser(req);
    const { sid } = sidParams.parse(req.params);
    const s = pm.get(sid);
    if (!s || s.userId !== user.id) return { alive: false };
    pm.touch(s);
    const body = z.object({ positionS: z.number().min(0).optional() }).safeParse(req.body ?? {});
    if (body.success && body.data.positionS !== undefined) s.positionS = body.data.positionS;
    return { alive: true };
  });

  /** Throughput probe for Auto quality. */
  /** Subtitle auto-sync: the delay that lines the chosen subtitles up with the speech near positionS. */
  app.post('/playback/sessions/:sid/subtitle-sync', async (req) => {
    const user = requireUser(req);
    const { sid } = sidParams.parse(req.params);
    const s = getSession(sid);
    if (s.userId !== user.id) throw new HttpError(404, 'session_not_found', 'Playback session not found');
    const body = syncBody.parse(req.body);
    const st = s.streams.find((x) => x.id === body.streamId && x.type === 'subtitle');
    if (!st) throw new HttpError(404, 'no_subtitle', 'Subtitle not found');
    if (!isTextSubtitle(st.codec)) throw new HttpError(422, 'subtitle_not_text', 'Picture subtitles can’t be synced automatically');
    if (!s.decision.audio) throw new HttpError(422, 'no_audio', 'This video has no audio to sync to');
    return syncSubtitle(ctx, {
      input: ctx.downloads?.inputFor(s.file.path) ?? s.file.path,
      audioIndex: s.decision.audio.streamIndex,
      subtitle: st,
      positionS: body.positionS,
      durationS: s.probed.durationS,
    }).catch((err: Error) => {
      throw err instanceof HttpError ? err : new HttpError(500, 'sync_failed', err.message);
    });
  });

  /** Keep a subtitle's delay and speed with the file, for every viewer and device. */
  app.put('/playback/sessions/:sid/subtitle-timing', async (req) => {
    const user = requireUser(req);
    const { sid } = sidParams.parse(req.params);
    const s = getSession(sid);
    if (s.userId !== user.id) throw new HttpError(404, 'session_not_found', 'Playback session not found');
    const body = subtitleTimingSchema.parse(req.body);
    const st = s.streams.find((x) => x.id === body.streamId && x.type === 'subtitle');
    if (!st) throw new HttpError(404, 'no_subtitle', 'Subtitle not found');
    setTiming(ctx, s.file.id, st, { offsetS: body.offsetS, speed: body.speed, source: body.source });
    return { ok: true };
  });

  app.get('/playback/bandwidth', async (req, reply) => {
    requireUser(req);
    const q = z.object({ bytes: z.coerce.number().int().min(10_000).max(10_000_000).default(2_000_000) }).parse(req.query);
    const chunk = crypto.randomBytes(64 * 1024);
    reply
      .header('Content-Type', 'application/octet-stream')
      .header('Cache-Control', 'no-store')
      .header('Content-Length', String(q.bytes));
    let left = q.bytes;
    const { Readable } = await import('node:stream');
    const stream = new Readable({
      read() {
        if (left <= 0) return this.push(null);
        const n = Math.min(left, chunk.length);
        left -= n;
        this.push(n === chunk.length ? chunk : chunk.subarray(0, n));
      },
    });
    return reply.send(stream);
  });

  // ── Streaming (the unguessable session id is the capability) ───────────
  app.get('/stream/:sid/master.m3u8', async (req, reply) => {
    const s = getSession(sidParams.parse(req.params).sid);
    if (!s.plan) throw new HttpError(400, 'not_hls', 'Direct-play session');
    return reply.header('Content-Type', 'application/vnd.apple.mpegurl').header('Cache-Control', 'no-cache').send(pm.masterPlaylist(s));
  });

  app.get('/stream/:sid/video.m3u8', async (req, reply) => {
    const s = getSession(sidParams.parse(req.params).sid);
    return reply.header('Content-Type', 'application/vnd.apple.mpegurl').header('Cache-Control', 'no-cache').send(pm.mediaPlaylist(s));
  });

  app.get('/stream/:sid/init.mp4', async (req, reply) => {
    const s = getSession(sidParams.parse(req.params).sid);
    if (!s.transcoder) throw new HttpError(400, 'not_hls', 'Direct-play session');
    const file = await s.transcoder.getInit().catch((err: Error) => {
      throw new HttpError(500, 'transcode_failed', err.message);
    });
    return sendFile(reply, file, 'video/mp4');
  });

  app.get('/stream/:sid/seg/:n.m4s', async (req, reply) => {
    const { sid, n } = segParams.parse(req.params);
    const s = getSession(sid);
    if (!s.transcoder || !s.plan) throw new HttpError(400, 'not_hls', 'Direct-play session');
    if (n >= s.plan.starts.length) throw new HttpError(404, 'no_segment', 'Segment out of range');
    s.positionS = s.plan.starts[n] ?? s.positionS;
    // Make sure init exists before serving media segments.
    await s.transcoder.getInit().catch(() => undefined);
    const file = await s.transcoder.getSegment(n).catch((err: Error) => {
      // 422, not 500: players don't retry it, so the viewer hears at once instead of minutes later.
      if (err instanceof UnreadableError) throw new HttpError(422, 'unreadable', err.message);
      throw new HttpError(500, 'transcode_failed', err.message);
    });
    return sendFile(reply, file, 'video/iso.segment');
  });

  app.get('/stream/:sid/subs/:streamId.m3u8', async (req, reply) => {
    const { sid, streamId } = subParams.parse(req.params);
    const s = getSession(sid);
    const st = s.streams.find((x) => x.id === streamId && x.type === 'subtitle' && isTextSubtitle(x.codec));
    if (!st) throw new HttpError(404, 'no_subtitle', 'Subtitle not found');
    return reply
      .header('Content-Type', 'application/vnd.apple.mpegurl')
      .header('Cache-Control', 'no-cache')
      .send(subtitlePlaylist(s.probed.durationS, streamId));
  });

  /** One chunk of an HLS subtitle rendition. */
  app.get('/stream/:sid/subs/:streamId/:n.vtt', async (req, reply) => {
    const { sid, streamId, n } = subParams.extend({ n: z.coerce.number().int().min(0).max(100_000) }).parse(req.params);
    const s = getSession(sid);
    const st = s.streams.find((x) => x.id === streamId && x.type === 'subtitle' && isTextSubtitle(x.codec));
    if (!st) throw new HttpError(404, 'no_subtitle', 'Subtitle not found');
    const from = n * SUB_CHUNK_S;
    const to = from + SUB_CHUNK_S;
    let body: string | null = null;
    if (!st.externalPath && !hasFullVtt(ctx, st)) {
      // The transcoder writes every text track as it reads the file; it runs well ahead of
      // playback, so wait a little for it rather than read the same stretch again.
      // (hls.js waits up to 30 s for a first byte.) Not for a stretch behind its start.
      // Stop waiting as soon as the player gives up on the request (seeks cancel many).
      const gone = () => req.raw.socket?.destroyed === true || reply.raw.destroyed;
      body = await pollFor(
        () => pm.sessionVttChunk(s, st.id, from, to),
        () => pm.sessionVttComing(s, from),
        { timeoutMs: 25_000, gone },
      );
      if (!body && gone()) return reply.status(204).send();
    }
    body ??= await ensureVttChunk(ctx, st, n, s.probed.durationS).catch((err: Error) => {
      throw new HttpError(500, 'subtitle_failed', err.message);
    });
    return reply
      .header('Content-Type', 'text/vtt; charset=utf-8')
      .header('Cache-Control', 'private, max-age=3600')
      .send(withTimestampMap(body));
  });

  /** Whole-file WebVTT (direct play <track>). */
  app.get('/stream/:sid/subs/:streamId.vtt', async (req, reply) => {
    const { sid, streamId } = subParams.parse(req.params);
    const s = getSession(sid);
    const st = s.streams.find((x) => x.id === streamId && x.type === 'subtitle' && isTextSubtitle(x.codec));
    if (!st) throw new HttpError(404, 'no_subtitle', 'Subtitle not found');
    const file = await ensureVtt(ctx, st).catch((err: Error) => {
      throw new HttpError(500, 'subtitle_failed', err.message);
    });
    const body = fs.readFileSync(file, 'utf8');
    return reply
      .header('Content-Type', 'text/vtt; charset=utf-8')
      .header('Cache-Control', 'private, max-age=3600')
      .send(s.plan ? withTimestampMap(body) : body);
  });

  /** Original ASS/SSA script for styled rendering in the browser (JASSUB). */
  app.get('/stream/:sid/subs/:streamId.ass', async (req, reply) => {
    const { sid, streamId } = subParams.parse(req.params);
    const s = getSession(sid);
    const st = s.streams.find((x) => x.id === streamId && x.type === 'subtitle' && isAssCodec(x.codec));
    if (!st) throw new HttpError(404, 'no_subtitle', 'ASS subtitle not found');
    const file = await ensureAss(ctx, st).catch((err: Error) => {
      throw new HttpError(500, 'subtitle_failed', err.message);
    });
    return reply
      .header('Content-Type', 'text/x-ssa; charset=utf-8')
      .header('Cache-Control', 'private, max-age=3600')
      .send(fs.readFileSync(file));
  });

  /** Fonts embedded in the file (MKV attachments) as URLs. */
  app.get('/stream/:sid/fonts', async (req) => {
    const s = getSession(sidParams.parse(req.params).sid);
    const names = await ensureFonts(ctx, s.file.id);
    return names.map((n) => `/api/stream/${s.id}/fonts/${n}`);
  });

  app.get('/stream/:sid/fonts/:name', async (req, reply) => {
    const { sid, name } = sidParams.extend({ name: z.string().regex(/^\d{3}\.(ttf|otf|ttc|woff2?)$/) }).parse(req.params);
    const s = getSession(sid);
    const p = path.join(fontsDir(ctx, s.file.id), name);
    if (!fs.existsSync(p)) throw new HttpError(404, 'not_found', 'Font not found');
    const ext = path.extname(name).slice(1);
    return sendFile(reply, p, ext.startsWith('woff') ? `font/${ext}` : ext === 'otf' ? 'font/otf' : 'font/ttf');
  });

  /** Direct play: the original file with HTTP range support. */
  app.get('/stream/:sid/direct', async (req, reply) => {
    const s = getSession(sidParams.parse(req.params).sid);
    if (s.decision.mode !== 'direct') throw new HttpError(400, 'not_direct', 'Not a direct-play session');
    const container = normalizeContainer(s.file.container ?? '', s.streams.map(streamToProbed));
    const file = s.file.path;
    // Still downloading: reads wait for their pieces instead of getting zeros.
    const open = ctx.downloads?.isPartial(file) ? (start: number, end: number) => ctx.downloads.gatedStream(file, start, end) : undefined;
    return sendRange(
      req,
      reply,
      file,
      MIME[container] ?? 'application/octet-stream',
      (pos) => {
        if (s.probed.durationS > 0 && s.file.size > 0) s.positionS = (pos / s.file.size) * s.probed.durationS;
      },
      open,
    );
  });
}

/**
 * Ask `get` every `stepMs` until it gives a value, `keepWaiting` turns false, `timeoutMs`
 * passes or `gone` says the client left. Returns the value, or null.
 */
export async function pollFor<T>(
  get: () => T | null,
  keepWaiting: () => boolean,
  opts: { timeoutMs: number; stepMs?: number; gone?: () => boolean },
): Promise<T | null> {
  const deadline = Date.now() + opts.timeoutMs;
  let value = get();
  while (!value && keepWaiting() && !opts.gone?.() && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, opts.stepMs ?? 300));
    value = get();
  }
  return value;
}

function sendFile(reply: FastifyReply, file: string, type: string) {
  const stat = fs.statSync(file);
  return reply
    .header('Content-Type', type)
    .header('Content-Length', String(stat.size))
    .header('Cache-Control', 'private, max-age=600')
    .send(fs.createReadStream(file));
}

function sendRange(
  req: FastifyRequest,
  reply: FastifyReply,
  file: string,
  type: string,
  onPos?: (pos: number) => void,
  open: (start: number, end: number) => NodeJS.ReadableStream = (start, end) => fs.createReadStream(file, { start, end }),
) {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    throw new HttpError(410, 'file_missing', 'File missing');
  }
  const size = stat.size;
  reply.header('Accept-Ranges', 'bytes').header('Content-Type', type).header('Cache-Control', 'private, max-age=0');
  reply.header('Content-Disposition', `inline; filename="${encodeURIComponent(path.basename(file))}"`);
  const range = parseRange(req.headers.range, size);
  if (range.kind === 'full') {
    reply.header('Content-Length', String(size));
    return reply.send(open(0, size - 1));
  }
  if (range.kind === 'unsatisfiable') return reply.status(416).header('Content-Range', `bytes */${size}`).send();
  const { start, end } = range;
  onPos?.(start);
  return reply
    .status(206)
    .header('Content-Range', `bytes ${start}-${end}/${size}`)
    .header('Content-Length', String(end - start + 1))
    .send(open(start, end));
}
