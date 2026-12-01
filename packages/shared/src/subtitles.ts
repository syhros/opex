/**
 * Subtitle overview and OpenSubtitles matching: what each file has, what OpenSubtitles offers
 * (searching is free; only downloads count against the daily limit) and picks to download.
 */
import { z } from 'zod';
import type { ImageRef } from './api';

/** One OpenSubtitles result for a file. */
export interface SubtitleMatch {
  /** OpenSubtitles subtitle id. */
  subtitleId: string;
  /** OpenSubtitles file id (what a download asks for). */
  osFileId: number;
  language: string;
  release: string;
  downloads: number;
  rating: number;
  hearingImpaired: boolean;
  machineTranslated: boolean;
  /** Made for this exact file (matched by its hash). */
  hashMatch: boolean;
  /** The frame rate it was timed for, when OpenSubtitles says. */
  fps?: number | null;
  /** opex already downloaded this result for the file. */
  downloaded?: boolean;
}

/** A subtitle track a file already has. */
export interface SubtitleTrackSummary {
  language: string | null;
  /** "SRT", "PGS", "ASS"… */
  format: string;
  forced: boolean;
  sdh: boolean;
  /** In the video file, a file next to it, or downloaded by opex. */
  source: 'embedded' | 'sidecar' | 'downloaded';
  title: string | null;
}

/** "Sync all subtitles" for a title: where it's got to, then what it did. */
export interface SubtitleSyncStatus {
  state: 'queued' | 'running' | 'done';
  /** Episode files in the title, and how many have been looked at. */
  files: number;
  filesDone: number;
  /** Subtitles tried, lined up (timing stored), and left alone because the samples didn't agree. */
  checked: number;
  synced: number;
  unsure: number;
  /** Subtitles whose timing was set by hand: kept as they are. */
  kept: number;
  /** Files with no text subtitle, or too short to sample. */
  skipped: number;
  finishedAt: number | null;
}

export interface ItemSubtitlesFile {
  fileId: number;
  itemId: number;
  /** Film title, or "S1 E3 · Title". */
  label: string;
  seasonNumber: number | null;
  episodeNumber: number | null;
  tracks: SubtitleTrackSummary[];
  /** Configured languages this file has no subtitle in. */
  missing: string[];
  /** Earlier OpenSubtitles searches that found nothing, by language. */
  noneFound: string[];
  /** opex couldn't read the file (still downloading, or damaged): not counted as missing. */
  unreadable: boolean;
  /** Subtitles on this file with stored timing (a delay or a frame-rate speed). */
  timed?: number;
  /** …of which run at another speed (timed for another frame rate). */
  drifting?: number;
}

/** GET /api/items/:id/subtitles: the item's files (a show's or season's episode files). */
export interface ItemSubtitlesResponse {
  itemId: number;
  kind: string;
  /** Languages set in Admin → Settings → Subtitles (2-letter codes). */
  languages: string[];
  files: ItemSubtitlesFile[];
  /** Per language and format, how many of the files have it ("English SRT: 20"). */
  coverage: { language: string | null; format: string; files: number }[];
  /** OpenSubtitles is set up (an API key is saved). */
  openSubtitles: boolean;
  /** The daily download limit is used up until then. */
  quotaBlockedUntil: string | null;
}

export interface SubtitleSearchResponse {
  language: string;
  results: SubtitleMatch[];
}

/** One file in a "find missing subtitles" run. */
export interface MissingScanEntry {
  fileId: number;
  itemId: number;
  label: string;
  seasonNumber: number | null;
  episodeNumber: number | null;
  language: string;
  state: 'pending' | 'found' | 'none' | 'error';
  /** The best match (human translations first, then most downloaded). */
  match: SubtitleMatch | null;
  /** How many matches OpenSubtitles had. */
  matches: number;
  error?: string;
  /** The file now has a subtitle opex downloaded in this language (the match or another). */
  downloaded?: boolean;
}

/** A film, or a show with its episodes. */
export interface MissingScanGroup {
  key: string;
  kind: 'movie' | 'show';
  itemId: number;
  title: string;
  year: number | null;
  poster: ImageRef | null;
  entries: MissingScanEntry[];
}

export interface MissingScanStatus {
  /** 'all' (the whole library) or the item it was run for. */
  scope: 'all' | number;
  state: 'idle' | 'running' | 'done' | 'cancelled' | 'error';
  total: number;
  checked: number;
  found: number;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  groups: MissingScanGroup[];
}

const lang = z.string().regex(/^[a-zA-Z]{2}(-[a-zA-Z]{2})?$/);

export const subtitlePickSchema = z.object({
  // Becomes part of a file name: letters, digits, _ and - only.
  subtitleId: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/),
  osFileId: z.number().int().positive(),
  release: z.string().max(400).optional(),
  hearingImpaired: z.boolean().optional(),
  /** The frame rate OpenSubtitles says it was timed for: sets its speed on this file. */
  fps: z.number().positive().max(240).nullable().optional(),
});
export type SubtitlePick = z.infer<typeof subtitlePickSchema>;

export const subtitleDownloadSchema = z.object({
  picks: z
    .array(z.object({ fileId: z.number().int().positive(), language: lang }).merge(subtitlePickSchema))
    .min(1)
    .max(5000),
});
export type SubtitleDownloadInput = z.infer<typeof subtitleDownloadSchema>;

export const missingScanSchema = z.object({
  /** Limit the run to one film, show or season. */
  itemId: z.number().int().positive().optional(),
  /** Search files again that OpenSubtitles had nothing for last time. */
  retryNone: z.boolean().optional(),
});
export type MissingScanInput = z.infer<typeof missingScanSchema>;

export const itemSubtitleRequestSchema = z.object({
  language: lang.optional(),
  replace: z.boolean().optional(),
  /** Download this result instead of the best match. */
  pick: subtitlePickSchema.optional(),
  /** Only this file of the item. */
  fileId: z.number().int().positive().optional(),
});
