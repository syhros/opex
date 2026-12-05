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
  toneMapping: z.enum(['bt2390', 'hable', 'mobius', 'reinhard', 'linear', 'gamma', 'clip']).default('bt2390'),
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
    .union([z.literal(''), z.string().max(300).regex(/^https?:\/\/[^\s/]+(\/[^\s]*)?$/, 'Start with https:// (or http://)')])
    .default(''),
  /** Find TV intros (chapters, then audio fingerprints across a season) for "Skip intro". */
  introDetection: z.boolean().default(true),
  /** Check subtitle files against the speech in the background; Needs attention lists the ones out of time. */
  subtitleCheck: z.boolean().default(true),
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
