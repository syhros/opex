import { and, eq } from 'drizzle-orm';
import { DEFAULT_PREFS, userPrefsSchema, type SeriesSubtitlePref, type UserPrefs } from '@opex/shared';
import type { Ctx } from '../context';
import { showPrefs, userPrefs } from '../db/schema';

export function getPrefs(ctx: Pick<Ctx, 'db'>, userId: number): UserPrefs {
  const row = ctx.db.select().from(userPrefs).where(eq(userPrefs.userId, userId)).get();
  const parsed = userPrefsSchema.safeParse({ ...DEFAULT_PREFS, ...(row?.prefs ?? {}) });
  return parsed.success ? parsed.data : DEFAULT_PREFS;
}

export function setPrefs(ctx: Pick<Ctx, 'db'>, userId: number, patch: Partial<UserPrefs>): UserPrefs {
  const next = userPrefsSchema.parse({ ...getPrefs(ctx, userId), ...patch });
  ctx.db
    .insert(userPrefs)
    .values({ userId, prefs: next })
    .onConflictDoUpdate({ target: userPrefs.userId, set: { prefs: next } })
    .run();
  return next;
}

// ── Per-series subtitles ─────────────────────────────────────────────────

export function getSeriesSubtitles(ctx: Pick<Ctx, 'db'>, userId: number, showId: number): SeriesSubtitlePref | null {
  const row = ctx.db.select().from(showPrefs).where(and(eq(showPrefs.userId, userId), eq(showPrefs.showId, showId))).get();
  return row ? { mode: row.subtitleMode, language: row.subtitleLanguage } : null;
}

export function setSeriesSubtitles(ctx: Pick<Ctx, 'db'>, userId: number, showId: number, pref: SeriesSubtitlePref | null): void {
  if (!pref) {
    ctx.db.delete(showPrefs).where(and(eq(showPrefs.userId, userId), eq(showPrefs.showId, showId))).run();
    return;
  }
  const values = { subtitleMode: pref.mode, subtitleLanguage: pref.language, updatedAt: new Date().toISOString() };
  ctx.db
    .insert(showPrefs)
    .values({ userId, showId, ...values })
    .onConflictDoUpdate({ target: [showPrefs.userId, showPrefs.showId], set: values })
    .run();
}

/** The user's prefs with a series choice applied (for an episode's playback session). */
export function prefsForItem(ctx: Pick<Ctx, 'db'>, userId: number, showId: number | null): UserPrefs {
  const prefs = getPrefs(ctx, userId);
  const series = showId ? getSeriesSubtitles(ctx, userId, showId) : null;
  if (!series) return prefs;
  return { ...prefs, subtitleMode: series.mode, subtitleLanguage: series.language ?? prefs.subtitleLanguage };
}
