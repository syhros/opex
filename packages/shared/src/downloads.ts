/**
 * Downloads: search Prowlarr for releases of a film or show, send the chosen one to
 * qBittorrent, and track it until it lands in the library under a clean name.
 */
import { z } from 'zod';

// â”€â”€ Settings â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export type SearchProvider = 'prowlarr' | 'jackett';
export type TorrentClientKind = 'qbittorrent' | 'transmission' | 'deluge' | 'utorrent';
/** "rename": opex names files cleanly and moves them into the library; "leave": they stay where the client saves them. */
export type OrganizeMode = 'rename' | 'leave';

export const SEARCH_PROVIDERS: { id: SearchProvider; label: string; port: number }[] = [
  { id: 'prowlarr', label: 'Prowlarr', port: 9696 },
  { id: 'jackett', label: 'Jackett', port: 9117 },
];
export const TORRENT_CLIENTS: { id: TorrentClientKind; label: string; port: number; canOrganize: boolean; user: boolean }[] = [
  { id: 'qbittorrent', label: 'qBittorrent', port: 8080, canOrganize: true, user: true },
  { id: 'transmission', label: 'Transmission', port: 9091, canOrganize: true, user: true },
  { id: 'deluge', label: 'Deluge', port: 8112, canOrganize: true, user: false },
  { id: 'utorrent', label: 'µTorrent / BitTorrent', port: 8080, canOrganize: false, user: true },
];

export interface DownloadSettings {
  searchProvider: SearchProvider;
  /** e.g. http://127.0.0.1:9696 */
  prowlarrUrl: string;
  /** e.g. http://127.0.0.1:9117 */
  jackettUrl: string;
  /** Which torrent client the qbit* address, user name and password belong to. */
  torrentClient: TorrentClientKind;
  organize: OrganizeMode;
  /** e.g. http://127.0.0.1:8080 */
  qbitUrl: string;
  qbitUsername: string;
  /** qBittorrent category given to opex's torrents (created if missing). */
  qbitCategory: string;
  /** Library folder new films go into (one of the film libraries' folders). */
  moviesPath: string;
  /** Library folder new shows go into, unless the show already has a folder. */
  showsPath: string;
  /**
   * When qBittorrent sees the disk under another path than opex does (opex in Docker,
   * qBittorrent on the host): qBittorrent's prefix, e.g. "D:\Media".
   */
  remotePathPrefix: string;
  /** opex's path for the same folder, e.g. "/media/downloads". */
  localPathPrefix: string;
}

export const DEFAULT_DOWNLOAD_SETTINGS: DownloadSettings = {
  searchProvider: 'prowlarr',
  prowlarrUrl: '',
  jackettUrl: '',
  torrentClient: 'qbittorrent',
  organize: 'rename',
  qbitUrl: '',
  qbitUsername: '',
  qbitCategory: 'opex',
  moviesPath: '',
  showsPath: '',
  remotePathPrefix: '',
  localPathPrefix: '',
};

const url = z
  .string()
  .trim()
  .max(500)
  .refine((s) => s === '' || /^https?:\/\/[^\s]+$/i.test(s), 'Must be an http(s) address')
  .transform((s) => s.replace(/\/+$/, ''));

export const downloadSettingsPatchSchema = z.object({
  searchProvider: z.enum(['prowlarr', 'jackett']).optional(),
  prowlarrUrl: url.optional(),
  prowlarrApiKey: z.string().trim().max(200).optional(),
  jackettUrl: url.optional(),
  jackettApiKey: z.string().trim().max(200).optional(),
  torrentClient: z.enum(['qbittorrent', 'transmission', 'deluge', 'utorrent']).optional(),
  organize: z.enum(['rename', 'leave']).optional(),
  qbitUrl: url.optional(),
  qbitUsername: z.string().trim().max(200).optional(),
  qbitPassword: z.string().max(500).optional(),
  qbitCategory: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[^\\/]+$/, 'No slashes')
    .optional(),
  moviesPath: z.string().trim().max(1000).optional(),
  showsPath: z.string().trim().max(1000).optional(),
  remotePathPrefix: z.string().trim().max(1000).optional(),
  localPathPrefix: z.string().trim().max(1000).optional(),
});
export type DownloadSettingsPatch = z.infer<typeof downloadSettingsPatchSchema>;

export interface DownloadSettingsResponse extends DownloadSettings {
  prowlarrApiKeySet: boolean;
  jackettApiKeySet: boolean;
  qbitPasswordSet: boolean;
  /** Prowlarr and qBittorrent addresses are filled in. */
  configured: boolean;
  /** Folders of the film and TV libraries (the choices for moviesPath / showsPath). */
  libraryPaths: { movies: string[]; shows: string[] };
}

export interface DownloadTestResult {
  prowlarr: { ok: boolean; message: string; indexers?: number };
  qbit: { ok: boolean; message: string; version?: string };
}

// â”€â”€ Releases â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export type ReleaseResolution = '2160p' | '1080p' | '720p' | '576p' | '480p';
export type ReleaseSource = 'remux' | 'bluray' | 'web-dl' | 'webrip' | 'hdtv' | 'dvd' | 'cam';

/** HDR formats a release name can carry (hybrid releases carry several, e.g. DV + HDR10). */
export type ReleaseHdr = 'dv' | 'hdr10+' | 'hdr10' | 'hlg';

export interface ReleaseQuality {
  resolution: ReleaseResolution | null;
  source: ReleaseSource | null;
  codec: 'hevc' | 'avc' | 'av1' | 'xvid' | null;
  /** The best HDR format named (Dolby Vision over HDR10+ over plain HDR), or null for SDR. */
  hdr: 'dv' | 'hdr10+' | 'hdr' | null;
  /** Every HDR format the name gives, best first ("HDR" alone counts as HDR10). */
  hdrFormats: ReleaseHdr[];
  /** e.g. "Atmos", "TrueHD 7.1", "DDP 5.1", "AAC". */
  audio: string | null;
}

export interface Release {
  /** Handle for grabbing this result (valid for a while after the search). */
  id: string;
  title: string;
  indexer: string;
  size: number;
  seeders: number | null;
  leechers: number | null;
  /** ISO date the release was published. */
  publishDate: string | null;
  /** The indexer's page for the release. */
  infoUrl: string | null;
  quality: ReleaseQuality;
  /** Season(s) / episode the release name says it holds. */
  seasons: number[];
  episode: number | null;
  /** The name matches what was searched for (title, and year / season when known). */
  matches: boolean;
  /** Why this one is a poor pick (e.g. "Not the same title", "CAM"), or null. */
  warning: string | null;
}

export const releaseSearchSchema = z.object({
  kind: z.enum(['movie', 'show']),
  tmdbId: z.number().int().positive(),
  /** Shows: a season (null = whole show / all seasons). */
  season: z.number().int().min(0).max(500).nullable().optional(),
  /** Shows: one episode of `season`. */
  episode: z.number().int().min(0).max(5000).nullable().optional(),
  /** Search text instead of the generated one. */
  query: z.string().trim().max(200).optional(),
});
export type ReleaseSearchInput = z.infer<typeof releaseSearchSchema>;

export interface ReleaseSearchResponse {
  query: string;
  releases: Release[];
}

export const grabSchema = z.object({
  releaseId: z.string().min(1).max(100),
});

// â”€â”€ Downloads â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export type DownloadState =
  'adding' | 'metadata' | 'downloading' | 'paused' | 'stalled' | 'completed' | 'error';

export interface DownloadFileInfo {
  /** Where the file lives (or will live) in the library. */
  path: string;
  size: number;
  /** 0..1 */
  progress: number;
  /** The library film / episode once the file has been scanned. */
  itemId: number | null;
  /** Season / episode the file name says it is (shows). */
  season: number | null;
  episode: number | null;
  /** Seconds until this file (and everything before it) is downloaded, at the current speed. */
  etaS: number | null;
  /** Running time used for the watch-now rule, in seconds. */
  runtimeS: number | null;
  /** It can be played now: finished, or it will finish 5 minutes before playback catches up. */
  canWatch: boolean;
  /** Why not (yet), when canWatch is false. */
  watchNote: string | null;
}

export interface DownloadInfo {
  id: number;
  kind: 'movie' | 'show';
  tmdbId: number;
  title: string;
  year: number | null;
  season: number | null;
  episode: number | null;
  releaseTitle: string;
  indexer: string | null;
  size: number;
  state: DownloadState;
  /** 0..1 over the files opex asked for. */
  progress: number;
  downloadBps: number;
  uploadBps: number;
  etaS: number | null;
  seeds: number;
  peers: number;
  /** The library film or show, once scanned. */
  itemId: number | null;
  /** Library folder the download goes into. */
  targetPath: string | null;
  files: DownloadFileInfo[];
  error: string | null;
  addedAt: string;
  completedAt: string | null;
}

/** Seconds of slack the watch-now rule keeps between the download and playback. */
export const WATCH_NOW_BUFFER_S = 300;
