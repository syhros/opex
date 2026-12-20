import { z } from 'zod';
import { qualityIdSchema } from './quality';

export const subtitleModeSchema = z.enum(['off', 'forced', 'always']);
export type SubtitleMode = z.infer<typeof subtitleModeSchema>;

export const subtitleStyleSchema = z.object({
  size: z.enum(['small', 'medium', 'large', 'xlarge']).default('medium'),
  /** 0..1 background opacity behind cues. */
  background: z.number().min(0).max(1).default(0.5),
  position: z.enum(['bottom', 'raised', 'top']).default('bottom'),
  font: z.enum(['sans', 'serif', 'mono', 'rounded']).default('sans'),
  color: z.enum(['white', 'yellow', 'cyan', 'green']).default('white'),
  /** Text edge: auto = a shadow when the background is faint. */
  edge: z.enum(['auto', 'none', 'shadow', 'outline', 'raised']).default('auto'),
  bold: z.boolean().default(false),
  /** Fine size: multiplier of the base size (overrides `size` once set). */
  scale: z.number().min(0.5).max(3).optional(),
  /** Fine height: distance of bottom subtitles from the bottom edge, % of the picture. */
  lift: z.number().min(0).max(60).optional(),
});

/** Home's rows, in their default order. Trending rows come from TMDB, the rest from your libraries. */
export const HOME_ROW_IDS = [
  'continue',
  'recent-movies',
  'recent-episodes',
  'watchlist',
  'playlists',
  'because',
  'trending-movies',
  'trending-shows',
  'gems',
] as const;
export type HomeRowId = (typeof HOME_ROW_IDS)[number];

/**
 * Someone's saved Home rows, made whole: unknown and repeated rows dropped, rows they've never
 * placed (added in a later opex) put back in their default place, on.
 */
export function homeLayout(
  saved: readonly { id: string; on: boolean }[] | undefined,
): { id: HomeRowId; on: boolean }[] {
  const known = new Set<string>(HOME_ROW_IDS);
  const out: { id: HomeRowId; on: boolean }[] = [];
  for (const r of saved ?? []) {
    if (known.has(r.id) && !out.some((o) => o.id === r.id))
      out.push({ id: r.id as HomeRowId, on: r.on });
  }
  HOME_ROW_IDS.forEach((id, i) => {
    if (out.some((o) => o.id === id)) return;
    // After the nearest default-order row before it that is already placed.
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const k = out.findIndex((o) => o.id === HOME_ROW_IDS[j]);
      if (k >= 0) {
        at = k + 1;
        break;
      }
    }
    out.splice(at, 0, { id, on: true });
  });
  return out;
}

export const userPrefsSchema = z.object({
  /** ISO 639-2 code, e.g. "eng". */
  audioLanguage: z.string().min(2).max(8).default('eng'),
  subtitleLanguage: z.string().min(2).max(8).default('eng'),
  subtitleMode: subtitleModeSchema.default('forced'),
  quality: qualityIdSchema.default('auto'),
  autoplayNext: z.boolean().default(true),
  /** "Skip intro": a button, skipped automatically when playing on from the episode before, or not offered. */
  skipIntro: z.enum(['button', 'auto', 'off']).default('button'),
  subtitleStyle: subtitleStyleSchema.default({}),
  /** Draw ASS/SSA subtitles with their own fonts, colours and positions (else plain text). */
  styledSubtitles: z.boolean().default(true),
  theme: z.enum(['dark', 'light', 'system']).default('dark'),
  skipBackS: z.number().int().min(5).max(60).default(10),
  skipForwardS: z.number().int().min(5).max(120).default(30),
  /** Experimental: the player's "stream window" (a clean copy of the picture for screen sharing). */
  streamWindow: z.boolean().default(false),
  /** Friends' films and shows inside your own Films and TV pages (else each friend's apart). */
  joinedLibraries: z.boolean().default(false),
  /**
   * Home's rows, in order, each on or off (see homeLayout). Ids are kept as text: a row this opex
   * doesn't know (saved by a newer one) is skipped rather than throwing away every setting.
   */
  homeRows: z
    .array(z.object({ id: z.string().max(40), on: z.boolean() }))
    .max(30)
    .default(HOME_ROW_IDS.map((id) => ({ id, on: true }))),
  /** TMDB lists on the Search page before you type. */
  searchLists: z
    .object({ popular: z.boolean().default(true), topRated: z.boolean().default(true) })
    .default({}),
});
export type UserPrefs = z.infer<typeof userPrefsSchema>;
export const DEFAULT_PREFS: UserPrefs = userPrefsSchema.parse({});

/** Subtitles for one series: mode plus language (null = the user's default language). */
export const seriesSubtitleSchema = z.object({
  mode: subtitleModeSchema,
  language: z.string().min(2).max(8).nullable(),
});
export type SeriesSubtitlePref = z.infer<typeof seriesSubtitleSchema>;

export const serverSettingsSchema = z.object({
  metadataLanguage: z.string().default('en-GB'),
  metadataRegion: z.string().length(2).default('GB'),
  /** Anime: look titles up on AniList and fix episode numbers TMDB counts differently. */
  animeMetadata: z.boolean().default(true),
  hardwareAcceleration: z.boolean().default(true),
  encoderPreset: z.enum(['fast', 'balanced', 'quality']).default('balanced'),
  maxTranscodes: z.number().int().min(1).max(16).default(3),
  /** Convert HDR to SDR for screens that can't show HDR (off: HDR is sent as it is). */
  hdrToneMapping: z.boolean().default(true),
  toneMapping: z
    .enum(['bt2390', 'hable', 'mobius', 'reinhard', 'linear', 'gamma', 'clip'])
    .default('bt2390'),
  defaultRemoteQuality: qualityIdSchema.default('auto'),
  trickplay: z.boolean().default(true),
  trickplayIntervalS: z.number().int().min(2).max(60).default(10),
  /** Thumbnail, intro and credits jobs that run at once (each reads whole files). */
  backgroundJobs: z.number().int().min(1).max(8).default(2),
  scanTime: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .default('03:00'),
  watchFilesystem: z.boolean().default(true),
  cacheLimitGb: z.number().min(1).max(2000).default(50),
  markWatchedPercent: z.number().int().min(50).max(100).default(90),
  trustTailscaleHeaders: z.boolean().default(false),
  /**
   * The address people use to reach opex from other networks (your own domain, a reverse proxy,
   * Tailscale Funnel). Empty: the Tailscale address, when Remote access is on. Used for links
   * opex hands out, such as Watch together rooms.
   */
  publicUrl: z
    .union([
      z.literal(''),
      z
        .string()
        .max(300)
        .regex(/^https?:\/\/[^\s/]+(\/[^\s]*)?$/, 'Start with https:// (or http://)'),
    ])
    .default(''),
  /** Find TV intros (chapters, then audio fingerprints across a season) for "Skip intro". */
  introDetection: z.boolean().default(true),
  /** Compare episodes' sound to find intros and credits (one of sound and picture stays on). */
  introSound: z.boolean().default(true),
  /** Compare episodes' picture to find intros and credits. */
  introPicture: z.boolean().default(true),
  /** Check subtitle files against the speech in the background; Needs attention lists the ones out of time. */
  subtitleCheck: z.boolean().default(true),
  /** Look for damaged video files (blank stretches, black or undecodable pictures) in the background. Off unless turned on. */
  fileCheck: z.boolean().default(false),
  /** OpenSubtitles: languages to download (ISO 639-1, comma-separated, e.g. "en" or "en,fr"). */
  subtitleLanguages: z
    .string()
    .max(64)
    .regex(/^s*[a-zA-Z]{2}(-[a-zA-Z]{2})?(s*,s*[a-zA-Z]{2}(-[a-zA-Z]{2})?)*s*$/)
    .default('en'),
  /** File format OpenSubtitles converts downloads to. */
  subtitleFormat: z.enum(['srt', 'webvtt']).default('srt'),
  /** Hearing-impaired (SDH) subtitles: allowed, avoided, or only those. */
  subtitleHearingImpaired: z.enum(['include', 'exclude', 'only']).default('include'),
  /** Download missing subtitles for newly added files automatically. */
  subtitleAutoDownload: z.boolean().default(false),
  /** Ask GitHub once a day whether a newer opex is out. */
  updateCheck: z.boolean().default(true),
  /** Windows: install a new version by itself when nobody is watching. */
  autoUpdate: z.boolean().default(false),
  /** Save a backup (database + settings) on a schedule, keeping the last `backupKeep`. */
  backupSchedule: z.enum(['off', 'daily', 'weekly']).default('weekly'),
  backupTime: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .default('03:30'),
  /** Weekly backups: 0 = Sunday … 6 = Saturday. */
  backupWeekday: z.number().int().min(0).max(6).default(0),
  backupKeep: z.number().int().min(1).max(100).default(7),
  /** Where backups go (another drive is safer); empty: the backups folder in opex's data folder. */
  backupDir: z.string().max(500).default(''),
  /** Weekly, when nothing is playing: tidy and optimise the database. */
  dbUpkeep: z.boolean().default(true),
});
export type ServerSettings = z.infer<typeof serverSettingsSchema>;
export const DEFAULT_SETTINGS: ServerSettings = serverSettingsSchema.parse({});
