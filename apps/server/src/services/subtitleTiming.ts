/**
 * Subtitle timing kept with the file, not the browser: the delay and frame-rate speed a
 * subtitle needs on this copy of a title, set by hand in the player, found by auto sync, or
 * known from OpenSubtitles when it was downloaded. Everyone who plays the file gets it, on any
 * device. A subtitle file is keyed by its name and an embedded track by its index, so the
 * timing survives a re-probe (which gives streams new ids).
 */
import path from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import type { SubtitleTiming } from '@opex/shared';
import type { Ctx } from '../context';
import { mediaStreams, subtitleTiming, type MediaStream } from '../db/schema';

export function subKey(st: Pick<MediaStream, 'idx' | 'externalPath'>): string {
  return st.externalPath ? `file:${path.basename(st.externalPath)}` : `idx:${st.idx}`;
}

/** Frame rates subtitles are commonly timed for. */
export const SUBTITLE_FPS = [24000 / 1001, 24, 25, 30000 / 1001, 30] as const;

/**
 * The speed that maps a subtitle timed for `subFps` onto a video at `videoFps`, when the pair
 * is one that really drifts (film ↔ PAL, and the 1.001 NTSC slow-down); else 1. 29.97/30
 * subtitles on 24/25 fps video don't drift: time-based cues don't care about the frame count.
 */
export function speedForFps(subFps: number | null | undefined, videoFps: number | null | undefined): number {
  if (!subFps || !videoFps) return 1;
  const near = (a: number, b: number) => Math.abs(a - b) < 0.02;
  const family = (f: number) => (near(f, 23.976) || near(f, 24) || near(f, 25) ? 'film' : near(f, 29.97) || near(f, 30) ? 'ntsc' : null);
  const a = family(subFps);
  const b = family(videoFps);
  if (!a || a !== b) return 1;
  const r = subFps / videoFps;
  return Math.abs(r - 1) < 0.0005 ? 1 : Math.round(r * 1e6) / 1e6;
}

/** The video track's frame rate for a file, if probed. */
export function videoFps(ctx: Ctx, fileId: number): number | null {
  const v = ctx.db
    .select({ fps: mediaStreams.fps })
    .from(mediaStreams)
    .where(and(eq(mediaStreams.fileId, fileId), eq(mediaStreams.type, 'video')))
    .orderBy(mediaStreams.idx)
    .get();
  return v?.fps ?? null;
}

/** Stored timings for a file's subtitle streams, by stream id. */
export function timingsFor(ctx: Ctx, fileId: number, streams: Pick<MediaStream, 'id' | 'idx' | 'externalPath' | 'type'>[]): Record<number, SubtitleTiming> {
  const subs = streams.filter((s) => s.type === 'subtitle');
  if (!subs.length) return {};
  const rows = ctx.db
    .select()
    .from(subtitleTiming)
    .where(and(eq(subtitleTiming.fileId, fileId), inArray(subtitleTiming.subKey, subs.map(subKey))))
    .all();
  const byKey = new Map(rows.map((r) => [r.subKey, r]));
  const out: Record<number, SubtitleTiming> = {};
  for (const s of subs) {
    const r = byKey.get(subKey(s));
    if (r) out[s.id] = { offsetS: r.offsetS, speed: r.speed, source: r.source, subFps: r.subFps };
  }
  return out;
}

/** Save (or, back to as-timed, clear) a subtitle's timing for a file. */
export function setTiming(
  ctx: Ctx,
  fileId: number,
  st: Pick<MediaStream, 'idx' | 'externalPath'>,
  t: { offsetS: number; speed: number; source: SubtitleTiming['source']; subFps?: number | null },
): void {
  const key = subKey(st);
  const offsetS = Math.round(t.offsetS * 1000) / 1000;
  const speed = Math.round(t.speed * 1e6) / 1e6;
  if (offsetS === 0 && speed === 1 && !t.subFps) {
    ctx.db.delete(subtitleTiming).where(and(eq(subtitleTiming.fileId, fileId), eq(subtitleTiming.subKey, key))).run();
    return;
  }
  const values = { offsetS, speed, source: t.source, subFps: t.subFps ?? null, updatedAt: new Date().toISOString() };
  ctx.db
    .insert(subtitleTiming)
    .values({ fileId, subKey: key, ...values })
    .onConflictDoUpdate({ target: [subtitleTiming.fileId, subtitleTiming.subKey], set: values })
    .run();
}
