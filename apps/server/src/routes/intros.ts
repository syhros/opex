import {
  introApplySchema,
  introMarkerSchema,
  type IntroApplyResult,
  type IntroEpisode,
  type IntroShowResponse,
  type IntroShowsResponse,
} from '@opex/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, requireAdmin } from '../auth/auth';
import type { Ctx } from '../context';
import { items, mediaFiles, type MarkerSource } from '../db/schema';
import { NEEDS_READ_SQL, redetectShow } from '../library/intro';
import { findTemplate, templateFrom } from '../library/printMatch';
import { loadPrints, partSpan } from '../library/prints';

const round = (s: number) => Math.round(s * 10) / 10;

interface EpisodeRow {
  fileId: number;
  itemId: number;
  showId: number;
  seasonId: number | null;
  season: number | null;
  episode: number | null;
  title: string;
  duration: number;
  intro: string | null;
  recap: string | null;
  credits: string | null;
  checkedAt: string | null;
  printed: number;
  headStart: number | null;
}

function episodeRows(ctx: Ctx, where: 'show' | 'file', id: number): EpisodeRow[] {
  return ctx.db.$client
    .prepare(
      `SELECT f.id AS fileId, e.id AS itemId, e.show_id AS showId, e.parent_id AS seasonId, e.season_number AS season,
              e.episode_number AS episode, e.title, f.duration, f.intro, f.recap, f.credits, f.intro_checked_at AS checkedAt,
              EXISTS (SELECT 1 FROM episode_prints p WHERE p.file_id = f.id AND p.part = 'head' AND (p.audio IS NOT NULL OR p.video IS NOT NULL)) AS printed,
              (SELECT p.start_s FROM episode_prints p WHERE p.file_id = f.id AND p.part = 'head') AS headStart
         FROM media_files f JOIN items e ON e.id = f.item_id
        WHERE ${where === 'show' ? 'e.show_id' : 'f.id'} = ? AND e.kind = 'episode' AND f.missing_since IS NULL AND f.probe_state = 'done'
        ORDER BY e.season_number, e.episode_number, f.id`,
    )
    .all(id) as EpisodeRow[];
}

function toEpisode(r: EpisodeRow): IntroEpisode {
  const intro = r.intro ? (JSON.parse(r.intro) as IntroEpisode['intro']) : null;
  const recap = r.recap ? (JSON.parse(r.recap) as NonNullable<IntroEpisode['recap']>) : null;
  const credits = r.credits ? (JSON.parse(r.credits) as { start: number; source: MarkerSource }) : null;
  return {
    fileId: r.fileId,
    itemId: r.itemId,
    season: r.season ?? 0,
    episode: r.episode,
    title: r.title,
    durationS: r.duration,
    intro,
    recap: recap && recap.end > recap.start ? recap : null,
    credits: credits ? { start: credits.start, source: credits.source } : null,
    checked: r.checkedAt !== null,
    printed: !!r.printed,
    headEndS: r.printed && r.duration ? partSpan('head', r.duration).durS : null,
  };
}

/** Settings → Server → Intros & credits: what was found, setting markers by hand, and finding them in other episodes. */
export async function introRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.get('/admin/intros', async (req): Promise<IntroShowsResponse> => {
    requireAdmin(req);
    const shows = ctx.db.$client
      .prepare(
        `SELECT s.id AS showId, s.title, s.poster_id AS posterId, COUNT(*) AS episodes,
                SUM(json_extract(f.intro, '$.end') > json_extract(f.intro, '$.start')) AS intro,
                SUM(json_extract(f.credits, '$.start') < f.duration - 1) AS credits,
                SUM(f.intro_checked_at IS NOT NULL AND (f.intro IS NULL OR json_extract(f.intro, '$.end') <= json_extract(f.intro, '$.start'))) AS notFound,
                SUM(f.intro_checked_at IS NULL) AS unchecked,
                SUM(json_extract(f.intro, '$.source') IN ('manual', 'template') OR json_extract(f.credits, '$.source') IN ('manual', 'template')) AS manual
           FROM media_files f JOIN items e ON e.id = f.item_id JOIN items s ON s.id = e.show_id
          WHERE e.kind = 'episode' AND f.missing_since IS NULL AND f.probe_state = 'done'
          GROUP BY s.id
          ORDER BY s.sort_title COLLATE NOCASE`,
      )
      .all() as IntroShowsResponse['shows'];
    const queued = (ctx.db.$client.prepare(`SELECT COUNT(*) AS n FROM jobs WHERE type = 'intro' AND status IN ('queued', 'running')`).get() as { n: number }).n;
    // Episodes still to be read (new ones, and those not settled before prints existed).
    const toRead = (
      ctx.db.$client
        .prepare(
          `SELECT COUNT(*) AS n FROM media_files f JOIN items e ON e.id = f.item_id
            WHERE e.kind = 'episode' AND f.missing_since IS NULL AND f.probe_state = 'done' AND ${NEEDS_READ_SQL}`,
        )
        .get() as { n: number }
    ).n;
    return { shows: shows.map((s) => ({ ...s, intro: s.intro ?? 0, credits: s.credits ?? 0, notFound: s.notFound ?? 0, manual: s.manual ?? 0 })), queued, toRead };
  });

  app.get('/admin/intros/:showId', async (req): Promise<IntroShowResponse> => {
    requireAdmin(req);
    const { showId } = z.object({ showId: z.coerce.number().int().positive() }).parse(req.params);
    const show = ctx.db.select({ title: items.title }).from(items).where(eq(items.id, showId)).get();
    if (!show) throw new HttpError(404, 'not_found', 'Show not found');
    const seasons = new Map<number, IntroEpisode[]>();
    for (const r of episodeRows(ctx, 'show', showId)) {
      const e = toEpisode(r);
      (seasons.get(e.season) ?? seasons.set(e.season, []).get(e.season)!).push(e);
    }
    return { showId, title: show.title, seasons: [...seasons.entries()].map(([season, episodes]) => ({ season, episodes })) };
  });

  const fileParams = z.object({ fileId: z.coerce.number().int().positive() });
  const oneEpisode = (fileId: number) => {
    const r = episodeRows(ctx, 'file', fileId)[0];
    if (!r) throw new HttpError(404, 'not_found', 'Episode file not found');
    return r;
  };

  app.put('/admin/intros/files/:fileId', async (req): Promise<IntroEpisode> => {
    requireAdmin(req);
    const { fileId } = fileParams.parse(req.params);
    const body = introMarkerSchema.parse(req.body);
    const r = oneEpisode(fileId);
    const set: Partial<typeof mediaFiles.$inferInsert> = {};
    const now = new Date().toISOString();
    if (body.intro !== undefined) {
      if (body.intro && body.intro.end > r.duration) throw new HttpError(400, 'out_of_range', 'The intro ends after the episode does');
      // "No intro", by hand: an empty range, so detection leaves it alone and the player shows nothing.
      set.intro = body.intro ? { start: round(body.intro.start), end: round(body.intro.end), source: 'manual' } : { start: 0, end: 0, source: 'manual' };
      set.introCheckedAt = now;
    }
    if (body.recap !== undefined) {
      if (body.recap && body.recap.end > r.duration) throw new HttpError(400, 'out_of_range', 'The recap ends after the episode does');
      set.recap = body.recap ? { start: round(body.recap.start), end: round(body.recap.end), source: 'manual' } : { start: 0, end: 0, source: 'manual' };
    }
    if (body.credits !== undefined) {
      if (body.credits && body.credits.start >= r.duration) throw new HttpError(400, 'out_of_range', 'The credits start after the episode ends');
      // "No credits", by hand: credits that start at the very end.
      set.credits = { start: body.credits ? round(body.credits.start) : r.duration, scenes: [], source: 'manual' };
      set.creditsCheckedAt = now;
    }
    // "Automatic" again: forget the hand-set marker and let detection decide.
    if (body.reset?.includes('intro')) set.intro = null;
    if (body.reset?.includes('recap')) set.recap = null;
    if (body.reset?.includes('credits')) set.credits = null;
    ctx.db.update(mediaFiles).set(set).where(eq(mediaFiles.id, fileId)).run();
    if (body.reset?.length) redetectShow(ctx, r.showId);
    return toEpisode(oneEpisode(fileId));
  });

  app.post('/admin/intros/files/:fileId/apply', async (req): Promise<IntroApplyResult> => {
    requireAdmin(req);
    const { fileId } = fileParams.parse(req.params);
    const { part, scope } = introApplySchema.parse(req.body);
    const r = oneEpisode(fileId);
    const ep = toEpisode(r);
    const range =
      part === 'intro'
        ? ep.intro && ep.intro.end > ep.intro.start
          ? ep.intro
          : null
        : ep.credits && ep.credits.start < ep.durationS - 1
          ? { start: ep.credits.start, end: Math.min(ep.credits.start + 60, ep.durationS) }
          : null;
    if (!range) throw new HttpError(400, 'no_marker', `Set the ${part === 'intro' ? 'intro' : 'credits'} on this episode first`);
    const prints = loadPrints(ctx, fileId, part === 'intro' ? 'head' : 'tail');
    if (!prints || (!prints.audio && !prints.video)) throw new HttpError(409, 'not_read', 'This episode hasn’t been read for intros yet');
    const span = partSpan(part === 'intro' ? 'head' : 'tail', ep.durationS);
    if (range.start < span.fromS - 0.5 || range.end > span.fromS + span.durS + 0.5) {
      throw new HttpError(400, 'out_of_range', part === 'intro' ? 'Only an intro in the first 10 minutes can be looked for in other episodes' : 'Only credits in the last 5 minutes can be looked for in other episodes');
    }
    const template = templateFrom(prints, range);
    if (!template.audio && !template.video) throw new HttpError(400, 'too_short', 'The marked stretch is too short to look for');
    const result: IntroApplyResult = { found: 0, missed: 0, skipped: 0 };
    const now = new Date().toISOString();
    for (const other of episodeRows(ctx, 'show', r.showId)) {
      if (other.fileId === fileId || (scope === 'season' && other.seasonId !== r.seasonId)) continue;
      const current = toEpisode(other);
      if ((part === 'intro' ? current.intro?.source : current.credits?.source) === 'manual') {
        result.skipped++;
        continue;
      }
      const theirs = loadPrints(ctx, other.fileId, part === 'intro' ? 'head' : 'tail');
      if (!theirs || (!theirs.audio && !theirs.video)) {
        result.skipped++;
        continue;
      }
      const hit = findTemplate(template, theirs);
      if (!hit || hit.end > other.duration) {
        result.missed++;
        continue;
      }
      ctx.db
        .update(mediaFiles)
        .set(
          part === 'intro'
            ? { intro: { start: round(hit.start), end: round(hit.end), source: 'template' }, introCheckedAt: now }
            : { credits: { start: round(hit.start), scenes: [], source: 'template' }, creditsCheckedAt: now },
        )
        .where(eq(mediaFiles.id, other.fileId))
        .run();
      result.found++;
    }
    return result;
  });

  app.post('/admin/intros/:showId/recheck', async (req): Promise<{ queued: number }> => {
    requireAdmin(req);
    const { showId } = z.object({ showId: z.coerce.number().int().positive() }).parse(req.params);
    // Episodes already read are re-decided now; seasons with unread episodes get a job that
    // reads every episode of the season, settled ones included.
    redetectShow(ctx, showId);
    const seasons = ctx.db.$client
      .prepare(
        `SELECT DISTINCT e.parent_id AS id FROM media_files f JOIN items e ON e.id = f.item_id
          WHERE e.show_id = ? AND e.kind = 'episode' AND e.parent_id IS NOT NULL AND f.missing_since IS NULL AND f.probe_state = 'done'
            AND NOT EXISTS (SELECT 1 FROM episode_prints p WHERE p.file_id = f.id AND p.part = 'head')`,
      )
      .all(showId) as { id: number }[];
    for (const s of seasons) ctx.jobs.enqueue('intro', { seasonId: s.id, all: true }, { dedupeKey: `intro:${s.id}:all`, priority: -4 });
    return { queued: seasons.length };
  });
}
