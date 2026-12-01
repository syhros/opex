/**
 * "Sync all subtitles" for a series (or a film, or a season): every text subtitle on every
 * episode file is lined up with that file's speech, without anyone pressing play.
 *
 * Each subtitle is sampled at two points (a third and two thirds in). The result is stored only
 * when both agree: both matched with enough confidence, the same speed, and offsets within half
 * a second. Anything else is left alone, so a wrong guess never replaces good timing. Timing set
 * by hand is kept too. Progress shows in the job list; the series panel refreshes when done.
 */
import { and, eq, isNull, inArray } from 'drizzle-orm';
import { isTextSubtitle } from '@opex/shared';
import type { Ctx } from '../context';
import { items, mediaFiles, mediaStreams, subtitleTiming, type MediaStream } from '../db/schema';
import type { JobContext } from './jobs';
import { syncSubtitle } from '../playback/subsync';
import { setTiming, subKey } from './subtitleTiming';

export const SUBSYNC_JOB = 'subtitle-sync';

/** Two samples agree enough to trust. */
export function agree(a: { matched: boolean; offsetS: number; speed?: number }, b: { matched: boolean; offsetS: number; speed?: number }): boolean {
  return a.matched && b.matched && (a.speed ?? 1) === (b.speed ?? 1) && Math.abs(a.offsetS - b.offsetS) <= 0.5;
}

/** The files a title covers: its own, or every episode's for a show or season. */
export function filesFor(ctx: Ctx, itemId: number): number[] {
  const item = ctx.db.select({ kind: items.kind }).from(items).where(eq(items.id, itemId)).get();
  if (!item) return [];
  if (item.kind === 'show' || item.kind === 'season') {
    const rows = ctx.db.$client
      .prepare(
        `SELECT f.id FROM media_files f JOIN items e ON e.id = f.item_id
         WHERE e.kind = 'episode' AND ${item.kind === 'show' ? 'e.show_id' : 'e.parent_id'} = ? AND f.missing_since IS NULL AND f.probe_state = 'done'
         ORDER BY e.season_number, e.episode_number`,
      )
      .all(itemId) as { id: number }[];
    return rows.map((r) => r.id);
  }
  return ctx.db
    .select({ id: mediaFiles.id })
    .from(mediaFiles)
    .where(and(eq(mediaFiles.itemId, itemId), isNull(mediaFiles.missingSince), eq(mediaFiles.probeState, 'done')))
    .all()
    .map((r) => r.id);
}

export function registerSubtitleSync(ctx: Ctx): void {
  ctx.jobs.register(SUBSYNC_JOB, (p, jc) => runSync(ctx, Number(p.itemId), jc), { concurrency: 1, maxAttempts: 1 });
}

export function queueSubtitleSync(ctx: Ctx, itemId: number): { files: number } {
  const files = filesFor(ctx, itemId).length;
  if (files) ctx.jobs.enqueue(SUBSYNC_JOB, { itemId }, { dedupeKey: `subsync:${itemId}` });
  return { files };
}

async function runSync(ctx: Ctx, itemId: number, jc: JobContext): Promise<void> {
  const fileIds = filesFor(ctx, itemId);
  let synced = 0;
  let checked = 0;
  for (let i = 0; i < fileIds.length; i++) {
    if (jc.signal.aborted) break;
    const fileId = fileIds[i]!;
    const file = ctx.db.select().from(mediaFiles).where(eq(mediaFiles.id, fileId)).get();
    if (!file) continue;
    const streams = ctx.db.select().from(mediaStreams).where(eq(mediaStreams.fileId, fileId)).orderBy(mediaStreams.idx).all();
    const audio = streams.find((s) => s.type === 'audio' && s.isDefault) ?? streams.find((s) => s.type === 'audio');
    const durationS = file.duration ?? 0;
    const subs = streams.filter((s) => s.type === 'subtitle' && isTextSubtitle(s.codec));
    if (!audio || durationS < 120 || !subs.length) {
      jc.progress((i + 1) / fileIds.length);
      continue;
    }
    // Hand-set timing wins: leave those subtitles alone.
    const manual = new Set(
      ctx.db
        .select({ k: subtitleTiming.subKey })
        .from(subtitleTiming)
        .where(and(eq(subtitleTiming.fileId, fileId), eq(subtitleTiming.source, 'manual'), inArray(subtitleTiming.subKey, subs.map(subKey))))
        .all()
        .map((r) => r.k),
    );
    for (const st of subs) {
      if (jc.signal.aborted) break;
      if (manual.has(subKey(st))) continue;
      checked++;
      if (await syncOne(ctx, file.path, audio.idx, st, durationS, fileId)) synced++;
    }
    jc.progress((i + 1) / fileIds.length);
  }
  jc.log.info({ itemId, files: fileIds.length, checked, synced }, 'subtitles synced');
  const item = ctx.db.select({ id: items.id }).from(items).where(eq(items.id, itemId)).get();
  if (item) ctx.events.broadcast({ type: 'item-changed', itemId });
}

async function syncOne(ctx: Ctx, path: string, audioIndex: number, st: MediaStream, durationS: number, fileId: number): Promise<boolean> {
  const input = ctx.downloads?.inputFor(path) ?? path;
  try {
    const a = await syncSubtitle(ctx, { input, audioIndex, subtitle: st, positionS: durationS / 3, durationS });
    if (!a.matched) return false;
    const b = await syncSubtitle(ctx, { input, audioIndex, subtitle: st, positionS: (durationS * 2) / 3, durationS });
    if (!agree(a, b)) return false;
    setTiming(ctx, fileId, st, { offsetS: (a.offsetS + b.offsetS) / 2, speed: a.speed ?? 1, source: 'auto' });
    return true;
  } catch (err) {
    ctx.log.warn({ fileId, stream: st.id, err: (err as Error).message }, 'subtitle sync failed');
    return false;
  }
}
