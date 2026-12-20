import fs from 'node:fs';
import {
  artworkSelectSchema,
  itemSubtitleRequestSchema,
  itemPatchSchema,
  matchSchema,
  type ArtworkOption,
  type AttentionItem,
  type MatchCandidate,
} from '@opex/shared';
import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { HttpError, requireAdmin, requireUser, type AuthUser } from '../auth/auth';
import type { Ctx } from '../context';
import { images, itemImages, items, libraries, mediaFiles, type Item } from '../db/schema';
import { describeIncomplete } from '../library/probe';
import { summariesFor } from '../library/summaries';
import { getTrickplayInfo, trickplaySheetPath } from '../library/trickplay';
import { enqueueArtwork, ensureImageLocal, imageRefOf, storeUploadedArtwork, upsertImage } from '../metadata/artwork';
import { artworkOptions, LOW_CONFIDENCE, matchItem, rootItemOf, searchCandidates, type ItemHints } from '../metadata/matcher';
import { downloadedSubtitles, fetchSubtitle, languagesSetting, OpenSubtitlesError, osCredentials, searchMatches } from '../metadata/opensubtitles';
import { itemSubtitles } from '../metadata/subtitleFinder';
import { queueSubtitleSync, subtitleSyncStatus } from '../services/seriesSubtitleSync';
import { damagedFiles, recheckFile } from '../services/fileCheck';
import { applyDrift, coverageOf, describeDrift, driftedSubtitles, mismatchedSubtitles, partialSubtitles } from '../services/subtitleCheck';
import { getTmdb, tmdbHttpError, type TmdbImage } from '../metadata/tmdb';
import { reindexItems } from '../services/search-index';
import { requireViewer } from '../access/viewer';

const idParam = z.object({ id: z.coerce.number().int().positive() });

/** ffprobe's error, with what it most likely means in plain words first. */
export function explainProbeError(raw: string | null): string {
  const e = raw ?? '';
  if (/failed to start/i.test(e)) return `opex couldn’t run ffprobe, so it can’t read any file. Reinstall opex (on Linux or Docker, check ffmpeg is installed). (${e})`;
  const why = /starts with empty data/i.test(e)
    ? 'The file is empty inside: most likely a download that hasn’t finished (or was stopped).'
    : /moov atom not found|end of file|truncat|partial file/i.test(e)
    ? 'The file looks incomplete: still copying, or a download that didn’t finish.'
    : /invalid data found|EBML|corrupt|error reading header/i.test(e)
      ? 'The file looks damaged, or isn’t really a video file.'
      : /permission denied|EACCES|EPERM/i.test(e)
        ? 'opex isn’t allowed to read it: check the permissions of the file and its folder.'
        : /timed out/i.test(e)
          ? 'Reading it took too long: a slow, busy or sleeping drive?'
          : /no such file|ENOENT/i.test(e)
            ? 'The file wasn’t there when opex tried to read it.'
            : /outside the library/i.test(e)
              ? 'The file is outside the library’s folders.'
              : 'opex couldn’t read this file.';
  return e ? `${why} (ffprobe: ${e})` : why;
}

/** Why a film or show is unmatched. A `{tmdb-…}` tag that worked would have matched it, so a tag here didn't. */
export function unmatchedDetail(it: Pick<Item, 'title' | 'year' | 'kind' | 'hints'>): string {
  const base = `No confident TMDB match for "${it.title}"${it.year ? ` (${it.year})` : ''}`;
  const tag = (it.hints as { tmdbId?: number } | null)?.tmdbId;
  if (!tag) return base;
  const what = it.kind === 'movie' ? 'film' : 'show';
  return `${base}. Its folder says {tmdb-${tag}}, but TMDB has no ${what} with that id (a ${what === 'film' ? 'show' : 'film'}’s id, or a typo?). Fix the tag, or use Fix match.`;
}

function loadItem(ctx: Ctx, id: number): Item {
  const row = ctx.db.select().from(items).where(eq(items.id, id)).get();
  if (!row) throw new HttpError(404, 'not_found', 'Item not found');
  return row;
}

const COLUMN = { poster: 'posterId', backdrop: 'backdropId', logo: 'logoId' } as const;
const PREVIEW_SIZE = { poster: 'w342', backdrop: 'w780', logo: 'w500' } as const;

export async function metadataRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const admin = {
    preHandler: async (req: FastifyRequest) => {
      requireAdmin(req);
    },
  };

  app.get('/items/:id/match/search', admin, async (req) => {
    const { id } = idParam.parse(req.params);
    const q = z
      .object({ q: z.string().trim().max(200).optional(), year: z.coerce.number().int().min(1870).max(2100).optional() })
      .parse(req.query);
    const root = rootItemOf(ctx, loadItem(ctx, id));
    const hints = (root.hints ?? {}) as ItemHints;
    const query = q.q || root.title || hints.title || '';
    if (!query) return [] as MatchCandidate[];
    try {
      return await searchCandidates(ctx, root.kind === 'movie' ? 'movie' : 'show', query, q.year ?? (q.q ? undefined : root.year));
    } catch (err) {
      throw tmdbHttpError(err);
    }
  });

  app.post('/items/:id/match', admin, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = matchSchema.parse(req.body);
    const root = rootItemOf(ctx, loadItem(ctx, id));
    if (!getTmdb(ctx).hasKey()) throw new HttpError(400, 'tmdb_key', 'Add a TMDB API key in Settings first');
    let res;
    try {
      res = await matchItem(ctx, root.id, { mode: 'manual', tmdbId: body.tmdbId, lock: body.lock });
    } catch (err) {
      throw tmdbHttpError(err);
    }
    const itemId = res?.itemId ?? root.id;
    return { ok: true, itemId, item: summariesFor(ctx, req.user!.id, [itemId]).get(itemId) ?? null };
  });

  app.post('/items/:id/refresh', admin, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const root = rootItemOf(ctx, loadItem(ctx, id));
    const jobId = ctx.library.refreshItem(root.id, 'refresh');
    return reply.status(202).send({ ok: true, jobId });
  });

  app.post('/libraries/:id/refresh', admin, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const lib = ctx.db.select({ id: libraries.id }).from(libraries).where(eq(libraries.id, id)).get();
    if (!lib) throw new HttpError(404, 'not_found', 'Library not found');
    const queued = ctx.library.refreshLibrary(id);
    return reply.status(202).send({ ok: true, queued });
  });

  app.patch('/items/:id', admin, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = itemPatchSchema.parse(req.body);
    const item = loadItem(ctx, id);
    const hints = { ...((item.hints ?? {}) as ItemHints) };
    const edited = new Set(hints.userEdited ?? []);
    const patch: Partial<Item> = {};
    if (body.title !== undefined) {
      patch.title = body.title;
      edited.add('title');
      if (body.sortTitle === undefined) patch.sortTitle = body.title.replace(/^(the|a|an)\s+/i, '') || body.title;
    }
    if (body.sortTitle !== undefined) {
      patch.sortTitle = body.sortTitle || patch.title || item.title;
      edited.add('sortTitle');
    }
    if (body.year !== undefined) {
      patch.year = body.year;
      edited.add('year');
    }
    if (body.overview !== undefined) {
      patch.overview = body.overview;
      edited.add('overview');
    }
    if (body.tagline !== undefined) {
      patch.tagline = body.tagline;
      edited.add('tagline');
    }
    // Anime or not changes how episodes are numbered: refresh the show to renumber them.
    const animeChanged = body.anime !== undefined && item.kind === 'show' && body.anime !== item.anime;
    if (animeChanged) patch.anime = body.anime;
    if (body.lock === true) patch.matchState = 'locked';
    else if (body.lock === false && item.matchState === 'locked') patch.matchState = item.tmdbId ? 'matched' : 'unmatched';
    hints.userEdited = [...edited];
    ctx.db
      .update(items)
      .set({ ...patch, hints, updatedAt: new Date().toISOString() })
      .where(eq(items.id, id))
      .run();
    reindexItems(ctx, [id]);
    if (animeChanged && item.tmdbId) ctx.library.refreshItem(id, 'refresh');
    ctx.events.broadcast({ type: 'item-changed', itemId: id });
    return summariesFor(ctx, req.user!.id, [id]).get(id) ?? null;
  });

  app.get('/items/:id/artwork', admin, async (req) => {
    const { id } = idParam.parse(req.params);
    const { type } = z.object({ type: z.enum(['poster', 'backdrop', 'logo']).default('poster') }).parse(req.query);
    const item = loadItem(ctx, id);
    const tmdb = getTmdb(ctx);
    let imgs;
    try {
      imgs = await artworkOptions(ctx, item);
    } catch (err) {
      throw tmdbHttpError(err);
    }
    const list: TmdbImage[] =
      type === 'poster' ? (imgs.posters ?? []) : type === 'backdrop' ? (imgs.backdrops ?? imgs.stills ?? []) : (imgs.logos ?? []);
    const currentId = item[COLUMN[type]];
    const current = currentId ? ctx.db.select({ sourcePath: images.sourcePath }).from(images).where(eq(images.id, currentId)).get() : undefined;
    const out: ArtworkOption[] = list.slice(0, 60).map((i) => ({
      sourcePath: i.file_path,
      url: tmdb.imageUrl(i.file_path, PREVIEW_SIZE[type]),
      width: i.width ?? null,
      height: i.height ?? null,
      language: i.iso_639_1 ?? null,
      selected: current?.sourcePath === i.file_path,
    }));
    // The current image when it isn't one of TMDB's (an upload, a local file, another title's art).
    if (currentId && current && !out.some((o) => o.selected)) {
      const row = ctx.db.select().from(images).where(eq(images.id, currentId)).get();
      out.unshift({
        sourcePath: current.sourcePath,
        url: `/img/${currentId}?w=${type === 'poster' ? 342 : 780}`,
        width: row?.width ?? null,
        height: row?.height ?? null,
        language: null,
        selected: true,
      });
    }
    return out;
  });

  /** Upload a poster, backdrop or logo for any item (kept over TMDB's on refresh). */
  app.post('/items/:id/artwork/upload', admin, async (req) => {
    const { id } = idParam.parse(req.params);
    const { type } = z.object({ type: z.enum(['poster', 'backdrop', 'logo']) }).parse(req.query);
    const item = loadItem(ctx, id);
    if (!req.isMultipart()) throw new HttpError(400, 'expected_multipart', 'Upload the image as multipart/form-data');
    const file = await req.file();
    const buf = file ? await file.toBuffer() : null;
    if (!buf?.length) throw new HttpError(400, 'no_file', 'No image uploaded');
    const img = await storeUploadedArtwork(ctx, type, buf);
    const hints = { ...((item.hints ?? {}) as ItemHints) };
    hints.userArtwork = { ...(hints.userArtwork ?? {}), [type]: img.sourcePath };
    ctx.db
      .update(items)
      .set({ [COLUMN[type]]: img.id, hints, updatedAt: new Date().toISOString() })
      .where(eq(items.id, id))
      .run();
    ctx.db.insert(itemImages).values({ itemId: id, imageId: img.id }).onConflictDoNothing().run();
    ctx.events.broadcast({ type: 'item-changed', itemId: id });
    return { ok: true, image: imageRefOf(img) };
  });

  app.put('/items/:id/artwork', admin, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = artworkSelectSchema.parse(req.body);
    if (!/^\/[\w.-]+\.(jpe?g|png|svg|webp)$/i.test(body.sourcePath)) throw new HttpError(400, 'invalid_path', 'Not a TMDB image path');
    const item = loadItem(ctx, id);
    const imageId = upsertImage(ctx, { type: body.type, sourcePath: body.sourcePath });
    const hints = { ...((item.hints ?? {}) as ItemHints) };
    hints.userArtwork = { ...(hints.userArtwork ?? {}), [body.type]: body.sourcePath };
    ctx.db
      .update(items)
      .set({ [COLUMN[body.type]]: imageId, hints, updatedAt: new Date().toISOString() })
      .where(eq(items.id, id))
      .run();
    ctx.db.insert(itemImages).values({ itemId: id, imageId }).onConflictDoNothing().run();
    let row = null;
    try {
      row = await ensureImageLocal(ctx, imageId);
    } catch (err) {
      ctx.log.warn({ err: (err as Error).message, imageId }, 'artwork download failed; queued for retry');
      enqueueArtwork(ctx, [imageId], `pick:${imageId}`);
    }
    ctx.events.broadcast({ type: 'item-changed', itemId: id });
    return { ok: true, image: imageRefOf(row ?? ctx.db.select().from(images).where(eq(images.id, imageId)).get()) };
  });

  /**
   * OpenSubtitles for one item: films/episodes download now (most downloaded first);
   * shows/seasons queue a download per episode file.
   */
  /** Subtitles each file of a title has (a show's or season's: every episode's), by language and format. */
  app.get('/items/:id/subtitles', async (req) => {
    const viewer = requireViewer(ctx, req);
    const { id } = idParam.parse(req.params);
    const item = loadItem(ctx, id);
    if (!viewer.canSee({ item: item.id })) throw new HttpError(404, 'not_found', 'Item not found');
    return itemSubtitles(ctx, item.id, item.kind);
  });

  /** Line every text subtitle of a title (a show's: every episode's) up with the speech, in the background. */
  app.post('/items/:id/subtitles/sync', admin, async (req) => {
    const { id } = idParam.parse(req.params);
    const item = loadItem(ctx, id);
    return queueSubtitleSync(ctx, item.id);
  });

  /** Where "Sync all subtitles" has got to for a title, or what it did (null: not run since opex started). */
  app.get('/items/:id/subtitles/sync', admin, async (req) => {
    const { id } = idParam.parse(req.params);
    const item = loadItem(ctx, id);
    return subtitleSyncStatus(ctx, item.id);
  });

  /** What OpenSubtitles has for a film or episode (searching is free; nothing downloads). */
  app.get('/items/:id/subtitles/search', admin, async (req) => {
    const { id } = idParam.parse(req.params);
    const q = z.object({ language: z.string().regex(/^[a-zA-Z]{2}(-[a-zA-Z]{2})?$/).optional(), fileId: z.coerce.number().int().positive().optional() }).parse(req.query);
    if (!osCredentials(ctx).apiKey) throw new HttpError(409, 'no_opensubtitles_key', 'Set an OpenSubtitles API key in Admin → Settings first');
    const item = loadItem(ctx, id);
    if (item.kind !== 'movie' && item.kind !== 'episode') throw new HttpError(400, 'not_playable', 'Search a film or an episode');
    const file = ctx.db
      .select({ id: mediaFiles.id })
      .from(mediaFiles)
      .where(and(eq(mediaFiles.itemId, item.id), isNull(mediaFiles.missingSince), ...(q.fileId ? [eq(mediaFiles.id, q.fileId)] : [])))
      .orderBy(asc(mediaFiles.id))
      .get();
    if (!file) throw new HttpError(404, 'no_file', 'No file for this title');
    const language = (q.language ?? languagesSetting(ctx)[0] ?? 'en').toLowerCase();
    try {
      const have = downloadedSubtitles(ctx, [file.id]).get(file.id)?.ids;
      const results = (await searchMatches(ctx, file.id, language)).slice(0, 40).map((m) => ({ ...m, downloaded: !!have?.has(m.subtitleId) }));
      // What's already downloaded goes first, so the panel shows what the file has.
      return { language, results: results.sort((a, b) => Number(b.downloaded) - Number(a.downloaded)) };
    } catch (err) {
      const status = err instanceof OpenSubtitlesError && err.status >= 400 && err.status < 500 ? 400 : 502;
      throw new HttpError(status, 'opensubtitles_failed', err instanceof Error ? err.message : String(err));
    }
  });

  app.post('/items/:id/subtitles', admin, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = itemSubtitleRequestSchema.parse(req.body ?? {});
    if (!osCredentials(ctx).apiKey) throw new HttpError(409, 'no_opensubtitles_key', 'Set an OpenSubtitles API key in Admin → Settings first');
    const item = loadItem(ctx, id);
    const lang = (body.language ?? languagesSetting(ctx)[0] ?? 'en').toLowerCase();
    if (item.kind === 'show' || item.kind === 'season') {
      const rows = ctx.db.$client
        .prepare(`SELECT f.id FROM media_files f JOIN items e ON e.id = f.item_id WHERE e.kind = 'episode' AND ${item.kind === 'show' ? 'e.show_id' : 'e.parent_id'} = ? AND f.missing_since IS NULL`)
        .all(item.id) as { id: number }[];
      for (const r of rows) ctx.jobs.enqueue('subtitles', { fileId: r.id, language: lang }, { dedupeKey: `subs:${r.id}:${lang}`, priority: 1 });
      return { queued: rows.length, results: [] };
    }
    const files = ctx.db
      .select({ id: mediaFiles.id })
      .from(mediaFiles)
      .where(and(eq(mediaFiles.itemId, item.id), isNull(mediaFiles.missingSince), ...(body.fileId ? [eq(mediaFiles.id, body.fileId)] : [])))
      .orderBy(asc(mediaFiles.id))
      .all();
    // A picked result belongs to one file: the first (or the one named).
    const targets = body.pick ? files.slice(0, 1) : files;
    const results: { fileId: number; state: string; until?: string }[] = [];
    for (const f of targets) {
      try {
        const r = await fetchSubtitle(ctx, f.id, lang, { force: body.replace, pick: body.pick });
        results.push({ fileId: f.id, state: r.state, ...(r.state === 'deferred' ? { until: r.until.toISOString() } : {}) });
      } catch (err) {
        throw new HttpError(502, 'opensubtitles_failed', err instanceof Error ? err.message : String(err));
      }
    }
    return { queued: 0, results };
  });

  const buildAttention = (user: AuthUser): AttentionItem[] => {
    type Row = { itemId: number; reason: AttentionItem['reason']; detail: string; path: string | null; fileId?: number; subKey?: string };
    const rows: Row[] = [];
    const firstPath = (itemId: number, kind: Item['kind']): string | null => {
      if (kind === 'movie' || kind === 'episode') {
        return ctx.db.select({ path: mediaFiles.path }).from(mediaFiles).where(eq(mediaFiles.itemId, itemId)).orderBy(asc(mediaFiles.id)).get()?.path ?? null;
      }
      const ep = ctx.db
        .select({ path: mediaFiles.path })
        .from(mediaFiles)
        .innerJoin(items, eq(items.id, mediaFiles.itemId))
        .where(kind === 'show' ? eq(items.showId, itemId) : eq(items.parentId, itemId))
        .orderBy(asc(mediaFiles.id))
        .get();
      return ep?.path ?? null;
    };

    const unmatched = ctx.db
      .select()
      .from(items)
      .where(and(eq(items.matchState, 'unmatched'), inArray(items.kind, ['movie', 'show', 'episode'])))
      .orderBy(asc(items.sortTitle))
      .limit(500)
      .all();
    const unmatchedShows = new Set(unmatched.filter((i) => i.kind === 'show').map((i) => i.id));
    for (const it of unmatched) {
      if (it.kind === 'episode' && it.showId && unmatchedShows.has(it.showId)) continue; // the show row covers it
      rows.push({
        itemId: it.id,
        reason: 'unmatched',
        detail:
          it.kind === 'episode'
            ? `S${String(it.seasonNumber ?? 0).padStart(2, '0')}E${String(it.episodeNumber ?? 0).padStart(2, '0')} wasn't found on TMDB.` +
              (it.seasonNumber === 0 ? '' : ' If it’s a special, name it S00E… or put it in a "Specials" folder; otherwise check its season and episode numbers.')
            : unmatchedDetail(it),
        path: firstPath(it.id, it.kind),
      });
    }

    const missing = ctx.db
      .select({ id: mediaFiles.id, itemId: mediaFiles.itemId, path: mediaFiles.path, since: mediaFiles.missingSince })
      .from(mediaFiles)
      .where(and(isNotNull(mediaFiles.missingSince), isNotNull(mediaFiles.itemId)))
      .limit(500)
      .all();
    for (const f of missing) {
      rows.push({ itemId: f.itemId!, reason: 'missing_file', detail: `File missing since ${f.since!.slice(0, 10)}. Retry removes it if it’s still gone.`, path: f.path });
    }

    const failed = ctx.db
      .select({ id: mediaFiles.id, itemId: mediaFiles.itemId, path: mediaFiles.path, error: mediaFiles.probeError })
      .from(mediaFiles)
      .where(and(eq(mediaFiles.probeState, 'failed'), isNotNull(mediaFiles.itemId)))
      .limit(500)
      .all();
    // ffprobe itself not starting fails every file, not just this one: one row says so.
    const noFfprobe = failed.filter((f) => /failed to start/i.test(f.error ?? ''));
    for (const f of failed) {
      if (noFfprobe.length > 1 && noFfprobe.includes(f)) continue;
      rows.push({ itemId: f.itemId!, reason: 'probe_failed', detail: explainProbeError(f.error), path: f.path, fileId: f.id });
    }
    // Read fine, but far too small for its running time: it will stop partway through.
    const short = ctx.db
      .select({ id: mediaFiles.id, itemId: mediaFiles.itemId, path: mediaFiles.path, size: mediaFiles.size, duration: mediaFiles.duration })
      .from(mediaFiles)
      .where(and(eq(mediaFiles.probeState, 'done'), isNull(mediaFiles.missingSince), isNotNull(mediaFiles.itemId), gt(mediaFiles.duration, 300), sql`${mediaFiles.size} * 8.0 / ${mediaFiles.duration} < 100000`))
      .limit(500)
      .all();
    for (const f of short) rows.push({ itemId: f.itemId!, reason: 'probe_failed', detail: describeIncomplete(f), path: f.path, fileId: f.id });
    // Found by the opt-in Check files scan.
    for (const f of damagedFiles(ctx)) rows.push({ itemId: f.itemId, reason: 'damaged_file', detail: f.detail, path: f.path, fileId: f.fileId });

    const low = ctx.db
      .select()
      .from(items)
      .where(and(eq(items.matchState, 'matched'), inArray(items.kind, ['movie', 'show']), lt(items.matchConfidence, LOW_CONFIDENCE)))
      .orderBy(asc(items.matchConfidence))
      .limit(200)
      .all();
    for (const it of low) {
      rows.push({
        itemId: it.id,
        reason: 'low_confidence',
        detail: `Matched with ${Math.round((it.matchConfidence ?? 0) * 100)}% confidence`,
        path: firstPath(it.id, it.kind),
      });
    }

    for (const d of driftedSubtitles(ctx)) {
      rows.push({
        itemId: d.itemId,
        reason: 'subtitle_drift',
        detail: `This subtitle file ${describeDrift(d.offsetS, d.speed)}. Apply fixes its timing for everyone.`,
        path: d.path,
        fileId: d.fileId,
        subKey: d.subKey,
      });
    }
    for (const p of partialSubtitles(ctx)) {
      const cov = coverageOf(p.path);
      const min = (s: number) => Math.round(s / 60);
      rows.push({
        itemId: p.itemId,
        reason: 'subtitle_partial',
        detail: cov
          ? `This subtitle file only covers ${min(cov.firstS)}–${min(cov.lastS)} min of the ${min(p.durationS)} min video: probably one half of a two-part (CD1/CD2) set, or a download that was cut off. Swap it for a complete file.`
          : 'This subtitle file covers only part of the video. Swap it for a complete file.',
        path: p.path,
      });
    }
    for (const m of mismatchedSubtitles(ctx)) {
      rows.push({
        itemId: m.itemId,
        reason: 'subtitle_mismatch',
        detail: 'This subtitle file doesn’t line up with the speech anywhere: it may be for another episode or another cut. Swap the file, or turn it on and set the timing by hand.',
        path: m.path,
      });
    }

    const summaries = summariesFor(ctx, user.id, rows.map((r) => r.itemId));
    const out: AttentionItem[] = [];
    if (noFfprobe.length > 1) {
      out.push({
        item: null,
        reason: 'probe_failed',
        detail: `${noFfprobe.length} files couldn’t be read. ${explainProbeError(noFfprobe[0]!.error)}`,
        path: null,
      });
    }
    for (const r of rows) {
      const item = summaries.get(r.itemId);
      if (item) out.push({ item, reason: r.reason, detail: r.detail, path: r.path, ...(r.fileId ? { fileId: r.fileId } : {}), ...(r.subKey ? { subKey: r.subKey } : {}) });
    }
    // Files the scan couldn't read a title or episode from: no item to show, just the file.
    for (const lib of ctx.db.select({ id: libraries.id, type: libraries.type }).from(libraries).all()) {
      for (const u of ctx.settings.getValue<{ path: string; reason: string }[]>(`scan_unparsed_${lib.id}`) ?? []) {
        out.push({
          item: null,
          reason: 'unparsed',
          detail:
            lib.type === 'shows'
              ? u.reason === 'no show title'
                ? 'Couldn’t tell which show this is. Put it in a folder named after the show, e.g. "Show Name/Season 1/Show Name - S01E07.mkv".'
                : 'Couldn’t tell which episode this is. Name it like "Show Name - S01E07.mkv" (or S00E07 for a special).'
              : 'Couldn’t read a title from the name. Name it like "Film Title (2019).mkv".',
          path: u.path,
        });
      }
    }
    return out;
  };

  // Ignored ("dismissed") issues stay hidden until something about them changes (another
  // reason or file), so a refresh or rescan doesn't bring them back.
  const DISMISSED = 'attention_dismissed';
  const attentionKey = (a: AttentionItem) => `${a.reason}:${a.item?.id ?? 0}:${a.path ?? ''}`;
  const dismissed = () => new Set(ctx.settings.getValue<string[]>(DISMISSED) ?? []);

  /** What needs fixing; with ?ignored=1, the issues the admin chose to ignore instead. */
  app.get('/admin/attention', admin, async (req) => {
    const { ignored } = z.object({ ignored: z.enum(['0', '1']).optional() }).parse(req.query);
    const hidden = dismissed();
    return buildAttention(requireUser(req)).filter((a) => hidden.has(attentionKey(a)) === (ignored === '1'));
  });

  app.get('/admin/attention/dismissed', admin, async () => ({ count: dismissed().size }));

  /** Hide the given issues (or, with no keys, everything listed now) from Needs attention. */
  app.post('/admin/attention/dismiss', admin, async (req) => {
    const body = z.object({ keys: z.array(z.string().max(2000)).max(5000).optional() }).parse(req.body ?? {});
    const current = buildAttention(requireUser(req)).map(attentionKey);
    const keys = body.keys ? body.keys.filter((k) => current.includes(k)) : current;
    // Only issues that still exist are kept, so the list can't grow without bound.
    const next = [...new Set([...dismissed(), ...keys])].filter((k) => current.includes(k));
    ctx.settings.setValue(DISMISSED, next);
    return { dismissed: keys.length };
  });

  /** List ignored issues again: the given ones, or (no keys) all of them. */
  app.post('/admin/attention/restore', admin, async (req) => {
    const body = z.object({ keys: z.array(z.string().max(2000)).max(5000).optional() }).parse(req.body ?? {});
    const drop = body.keys ? new Set(body.keys) : null;
    const next = drop ? [...dismissed()].filter((k) => !drop.has(k)) : [];
    ctx.settings.setValue(DISMISSED, next);
    return { ignored: next.length };
  });

  /**
   * Retry everything: read the files that failed again, search TMDB again for unmatched and
   * doubtful titles, and quickly scan every library, removing files that are gone (not waiting
   * out the grace period). Returns the scan statuses; each library
   * stays busy until that work is done, then the list holds only what's still wrong.
   */
  app.post('/admin/attention/refresh', admin, async () => {
    // Files that couldn't be read get another go (a lock or a half-copied file may have
    // cleared although size and date are the same); a routine quick scan leaves them be.
    ctx.library.reprobeFailed();
    if (getTmdb(ctx).hasKey()) ctx.library.retryMatching();
    ctx.library.scanAll('incremental', { forgetMissing: true });
    return ctx.library.scanStatus();
  });

  /** Read a file again now (a "Couldn't read file" row's Try again). */
  app.post('/admin/attention/reprobe/:id', admin, async (req) => {
    const { id } = idParam.parse(req.params);
    if (!ctx.library.reprobe(id)) throw new HttpError(404, 'not_found', 'No such file');
    return { ok: true };
  });

  /** Look at a file again (a "Looks damaged" row's Check again, after replacing it, say). */
  app.post('/admin/attention/file-check/:id', admin, async (req) => {
    const { id } = idParam.parse(req.params);
    if (!recheckFile(ctx, id)) throw new HttpError(404, 'not_found', 'This file hasn’t been checked');
    return { ok: true };
  });

  /** A "Subtitles out of time" row's Apply: store the timing the check found. */
  app.post('/admin/attention/subtitle-timing/:id', admin, async (req) => {
    const { id } = idParam.parse(req.params);
    const { subKey } = z.object({ subKey: z.string().min(1).max(600) }).parse(req.body);
    if (!applyDrift(ctx, id, subKey)) throw new HttpError(404, 'not_found', 'Nothing to apply for this subtitle');
    return { ok: true };
  });

  app.delete('/admin/attention/dismissed', admin, async () => {
    ctx.settings.setValue(DISMISSED, []);
    return { ok: true };
  });

  // ── Trickplay ──────────────────────────────────────────────────────────

  app.get('/files/:id/trickplay', async (req) => {
    const viewer = requireViewer(ctx, req);
    const { id } = idParam.parse(req.params);
    if (!viewer.canSee({ file: id })) throw new HttpError(404, 'not_found', 'No trickplay thumbnails for this file');
    const info = getTrickplayInfo(ctx, id);
    if (!info) throw new HttpError(404, 'not_found', 'No trickplay thumbnails for this file');
    return info;
  });

  app.get('/files/:id/trickplay/:sheet', async (req, reply) => {
    const viewer = requireViewer(ctx, req);
    const { id, sheet } = z.object({ id: z.coerce.number().int().positive(), sheet: z.string().regex(/^\d{1,5}\.jpg$/) }).parse(req.params);
    if (!viewer.canSee({ file: id })) throw new HttpError(404, 'not_found', 'Sprite sheet not found');
    const p = trickplaySheetPath(ctx, id, Number.parseInt(sheet, 10));
    if (!p) throw new HttpError(404, 'not_found', 'Sprite sheet not found');
    reply.header('Content-Type', 'image/jpeg');
    reply.header('Cache-Control', 'private, max-age=86400');
    return reply.send(fs.createReadStream(p));
  });

}
