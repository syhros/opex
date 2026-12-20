/**
 * The HTTP contract between apps/server and apps/web.
 * Request bodies have zod schemas (validated on the server); responses are
 * plain TS interfaces. All routes are under /api and use cookie auth.
 */
import { z } from 'zod';
import { capabilityProfileSchema } from './capabilities';
import type { Chapter, HdrFormat, StreamType } from './media';
import type { Decision, PlayMode, Reason } from './playback/decide';
import { qualityIdSchema } from './quality';
import { serverSettingsSchema, userPrefsSchema, type ServerSettings, type UserPrefs } from './prefs';

// ── Common ───────────────────────────────────────────────────────────────

export type ItemKind = 'movie' | 'show' | 'season' | 'episode';
export type LibraryType = 'movies' | 'shows';
export type MatchState = 'pending' | 'matched' | 'unmatched' | 'locked';

export interface ApiError {
  error: string;
  message: string;
  details?: unknown;
}

export interface Paginated<T> {
  items: T[];
  total: number;
  nextCursor: string | null;
}

/** A locally cached image. URL: imageUrl(ref.id, width). */
export interface ImageRef {
  id: number;
  blurhash: string | null;
  width: number | null;
  height: number | null;
}

/** Build a resized artwork URL. Server serves webp (or avif with format). */
export function imageUrl(id: number, width: number, format: 'webp' | 'avif' | 'jpeg' = 'webp'): string {
  return `/img/${id}?w=${width}&f=${format}`;
}
export const IMAGE_WIDTHS = [160, 240, 320, 480, 640, 960, 1280, 1920] as const;
export function imageSrcSet(id: number, widths: readonly number[] = IMAGE_WIDTHS, format: 'webp' | 'avif' = 'webp'): string {
  return widths.map((w) => `${imageUrl(id, w, format)} ${w}w`).join(', ');
}

export interface UserItemState {
  positionS: number;
  durationS: number;
  /** 0..1 */
  progress: number;
  watched: boolean;
  lastPlayedAt: string | null;
}

/** One server's copy of a title (joined libraries). serverId null: this server. */
export interface TitleSource {
  serverId: number | null;
  serverName: string | null;
  itemId: number;
  resolution: string | null;
  hdr: string | null;
}

/** GET /api/joined/sources → copies of one title across this server and friends'. */
export interface TitleSourcesResponse {
  sources: TitleSource[];
}

/** GET /api/friends/servers/speeds → recent download speed from each friend's server (null: unreachable). */
export type FriendSpeeds = Record<string, { mbps: number; latencyMs: number } | null>;

/** Card-level item (posters, rows, grids, search results). */
export interface ItemSummary {
  id: number;
  kind: ItemKind;
  libraryId: number;
  title: string;
  year: number | null;
  sortTitle: string;
  poster: ImageRef | null;
  backdrop: ImageRef | null;
  /** Episode still (16:9). */
  still: ImageRef | null;
  logo: ImageRef | null;
  runtimeMin: number | null;
  rating: number | null;
  certification: string | null;
  genres: string[];
  overview: string | null;
  addedAt: string;
  /** Added in the last 14 days. */
  isNew: boolean;
  inWatchlist: boolean;
  state: UserItemState | null;
  /** Shows: number of unwatched episodes. Seasons too. */
  unwatchedCount: number | null;
  episodeCount: number | null;
  /** Shows: seasons with episodes in the library (Specials not counted). */
  seasonCount?: number | null;
  tmdbId?: number | null;
  /** Joined libraries: the title comes from a linked friend's server (and plays from there). */
  remote?: { serverId: number; serverName: string } | null;
  /**
   * Joined libraries: every copy of this title (yours and friends'), when there is more than one.
   * Play picks the best one; the title's page lets you choose.
   */
  sources?: TitleSource[] | null;
  // Episode / season context
  showId: number | null;
  showTitle: string | null;
  seasonNumber: number | null;
  episodeNumber: number | null;
  episodeEnd: number | null;
  airDate: string | null;
  /** e.g. "4K", "1080p" from the best file. */
  resolution: string | null;
  hdr: string | null;
  /**
   * Home "Recently Added Episodes" only: the card is the show's newest episode and
   * this is how many of the show's episodes were added in the 14 days before it.
   */
  newEpisodeCount?: number;
  /** Home hero only: the short tagline, shown when the overview is too long for the space. */
  tagline?: string | null;
}

export interface PersonCredit {
  personId: number;
  name: string;
  character: string | null;
  job: string | null;
  profile: ImageRef | null;
}

export interface StreamInfo {
  id: number;
  index: number;
  type: StreamType;
  codec: string;
  /** Human codec name. */
  codecName: string;
  profile: string | null;
  bitDepth: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  hdr: HdrFormat | null;
  channels: number | null;
  channelLayout: string | null;
  language: string | null;
  languageName: string;
  title: string | null;
  isDefault: boolean;
  isForced: boolean;
  isSdh: boolean;
  external: boolean;
  bitrate: number | null;
  /** Display label, e.g. "English (SDH) · SRT" */
  label: string;
}

export interface MediaFileInfo {
  id: number;
  path: string;
  size: number;
  container: string;
  durationS: number;
  bitrate: number | null;
  streams: StreamInfo[];
  chapters: Chapter[];
  missing: boolean;
}

export interface TechBadges {
  resolution: string | null;
  hdr: string | null;
  audio: string | null;
  atmos: boolean;
  cc: boolean;
  sdh: boolean;
}

export interface SeasonSummary {
  id: number;
  seasonNumber: number;
  title: string;
  poster: ImageRef | null;
  episodeCount: number;
  unwatchedCount: number;
  airYear: number | null;
}

export interface ItemDetail extends ItemSummary {
  originalTitle: string | null;
  tagline: string | null;
  releaseDate: string | null;
  studios: string[];
  cast: PersonCredit[];
  crew: PersonCredit[];
  tmdbId: number | null;
  imdbId: string | null;
  matchState: MatchState;
  files: MediaFileInfo[];
  badges: TechBadges;
  /** Shows only. */
  seasons: SeasonSummary[];
  /** Show/season: the episode Play/Resume should start. Movie/episode: itself. */
  playTarget: ItemSummary | null;
  /** Episodes: previous/next in order. */
  previousEpisode: ItemSummary | null;
  nextEpisode: ItemSummary | null;
  /** Shows: whether it's anime, by TMDB (auto) and by the admin (null: not set). */
  anime?: { auto: boolean; set: boolean | null };
}

export interface PersonSummary {
  id: number;
  name: string;
  profile: ImageRef | null;
  knownFor: string | null;
}

export interface PersonDetail extends PersonSummary {
  biography: string | null;
  birthday: string | null;
  placeOfBirth: string | null;
  items: (ItemSummary & { character: string | null; job: string | null })[];
}

// ── Setup & auth ─────────────────────────────────────────────────────────

export interface SetupStatus {
  /** True once an admin exists AND the wizard was completed. */
  complete: boolean;
  hasAdmin: boolean;
  hasTmdbKey: boolean;
  libraryCount: number;
  step: 'admin' | 'tmdb' | 'libraries' | 'transcoding' | 'scan' | 'done';
  /**
   * Creating the admin account from this browser needs the setup code from the server's log.
   * Only from /api/setup/status, and only while there's no account yet.
   */
  setupCodeRequired?: boolean;
}

export const setupAdminSchema = z.object({
  username: z.string().trim().min(2).max(64),
  password: z.string().min(8).max(256),
  /** Needed unless the browser is on the server itself (see SetupStatus.setupCodeRequired). */
  setupCode: z.string().trim().max(64).optional(),
});
// ── User accounts (admin) ────────────────────────────────────────────────

/** null = every library; otherwise the ids of the libraries the user may see. */
export const libraryAccessSchema = z.array(z.number().int().positive()).max(500).nullable();

export const createUserSchema = z.object({
  username: z.string().trim().min(2).max(64),
  password: z.string().min(8).max(256),
  isAdmin: z.boolean().default(false),
  libraryIds: libraryAccessSchema.default(null),
  /** The oldest age rating the user may watch (null = no limit). */
  maxAge: z.number().int().min(0).max(21).nullable().default(null),
  /** With a limit: also hide titles that have no rating. */
  hideUnrated: z.boolean().default(false),
});
export type CreateUserInput = z.infer<typeof createUserSchema>;

export const updateUserSchema = z
  .object({
    username: z.string().trim().min(2).max(64),
    /** A new password; the user's other sign-ins end. */
    password: z.string().min(8).max(256),
    isAdmin: z.boolean(),
    libraryIds: libraryAccessSchema,
    maxAge: z.number().int().min(0).max(21).nullable(),
    hideUnrated: z.boolean(),
  })
  .partial();
export type UpdateUserInput = z.infer<typeof updateUserSchema>;

export interface AdminUser {
  id: number;
  username: string;
  isAdmin: boolean;
  /** null = every library (always null for admins). */
  libraryIds: number[] | null;
  /** The oldest age rating they may watch; null = no limit (always null for admins). */
  maxAge: number | null;
  hideUnrated: boolean;
  createdAt: string;
  /** Most recent activity on any of the user's sign-ins, or null if never signed in. */
  lastSeenAt: string | null;
}

// ── Linked servers (sharing with friends) ────────────────────────────────

/** Make an invite for a friend's server: which libraries they get, and names. */
export const createInviteSchema = z.object({
  /** What you call the friend, e.g. "Sam". */
  name: z.string().trim().min(1).max(64),
  /** How your server introduces itself to them, e.g. "Alex's opex". */
  sharerName: z.string().trim().min(1).max(64),
  libraryIds: z.array(z.number().int().positive()).min(1).max(500),
  /** The address the friend's server will use; defaults to this server's sharing address. */
  url: z.string().trim().url().max(500).optional(),
});
export type CreateInviteInput = z.infer<typeof createInviteSchema>;

export interface CreatedInvite {
  id: number;
  /** Paste this into the friend's opex: `opex:<url>#<code>`. Shown once. */
  invite: string;
  expiresAt: string;
}

export interface PendingInvite {
  id: number;
  name: string;
  libraryIds: number[];
  createdAt: string;
  expiresAt: string;
}

export interface SharedLink {
  id: number;
  name: string;
  remoteName: string | null;
  libraryIds: number[];
  createdAt: string;
  lastSeenAt: string | null;
  /** People on the friend's server who have watched through this link. */
  people: { displayName: string; lastSeenAt: string | null }[];
}

export interface SharingOverview {
  invites: PendingInvite[];
  links: SharedLink[];
}

export const updateLinkSchema = z
  .object({ name: z.string().trim().min(1).max(64), libraryIds: z.array(z.number().int().positive()).min(1).max(500) })
  .partial();

/** Server-to-server: the friend's server redeems an invite code. */
export const acceptInviteSchema = z.object({
  code: z.string().min(16).max(128),
  /** The accepting server's name for itself. */
  name: z.string().trim().min(1).max(64),
});

export interface AcceptInviteResponse {
  token: string;
  name: string;
  libraries: { id: number; name: string; type: 'movies' | 'shows' }[];
  /** The sharing server's opex version (older servers leave it out). */
  version?: string;
}

export const addRemoteServerSchema = z.object({
  invite: z.string().trim().min(10).max(700),
  /** How this server introduces itself to the friend's (defaults to the admin's name). */
  name: z.string().trim().min(1).max(64).optional(),
});

export interface RemoteServerInfo {
  id: number;
  name: string;
  url: string;
  libraries: { id: number; name: string; type: 'movies' | 'shows' }[];
  createdAt: string;
  lastSeenAt: string | null;
  lastError: string | null;
  /** The opex version their server last reported; null if it hasn't been reached since. */
  version: string | null;
}

/**
 * Parse `opex:<url>#<code>` (or `<url>#<code>`) into its parts; null if it isn't one. A router
 * share adds `~<fingerprint>`: the SHA-256 of its self-signed certificate, which the friend's
 * server then pins.
 */
export function parseInvite(text: string): { url: string; code: string; fingerprint: string | null } | null {
  const t = text.trim().replace(/^opex:/i, '');
  const hash = t.lastIndexOf('#');
  if (hash < 0) return null;
  const url = t.slice(0, hash).replace(/\/+$/, '');
  const [code = '', fingerprint = null] = t.slice(hash + 1).split('~');
  if (!/^https?:\/\/[^\s/]+/i.test(url) || !/^[A-Za-z0-9_-]{16,128}$/.test(code)) return null;
  if (fingerprint !== null && !/^[A-Za-z0-9_-]{43}$/.test(fingerprint)) return null;
  return { url, code, fingerprint };
}

// ── How friends reach this server (the sharing port) ─────────────────────

export type SharingMode = 'off' | 'tailscale' | 'router';

export interface SharingSetupStatus {
  mode: SharingMode;
  /** The sharing port on this machine (only friend requests with a valid token are answered). */
  port: number;
  listening: boolean;
  /** The address invites use, once the chosen method is working. */
  publicUrl: string | null;
  /** Router mode: the certificate fingerprint friends pin (added to invites). */
  fingerprint: string | null;
  error: string | null;
  /** Offer the one-time "set up sharing with Tailscale for you" suggestion. */
  suggestTailscale: boolean;
  tailscale: {
    installed: boolean;
    running: boolean;
    dnsName: string | null;
    httpsEnabled: boolean;
    funnelOn: boolean;
    funnelPointsElsewhere: boolean;
    /** Tailscale wants Funnel approved in the browser (first time on a tailnet). */
    approveUrl: string | null;
    /** For setups opex can't drive (Docker, another machine): run this on the host. */
    manualCommand: string;
  };
  router: {
    externalPort: number;
    duckDomain: string | null;
    hasDuckToken: boolean;
    gatewayFound: boolean | null;
    publicAddress: string | null;
    /** The router has no public address: port forwarding can't work there. */
    cgnat: boolean;
  };
}

export const sharingSetupSchema = z.object({
  mode: z.enum(['off', 'tailscale', 'router']),
  externalPort: z.number().int().min(1024).max(65535).optional(),
  duckDomain: z.string().trim().max(63).optional(),
  duckToken: z.string().trim().max(100).optional(),
  dismissSuggestion: z.boolean().optional(),
});
export type SharingSetupInput = z.infer<typeof sharingSetupSchema>;

/** Reaching your own opex from anywhere: Tailscale serve, private to your tailnet. */
export interface RemoteAccessStatus {
  installed: boolean;
  running: boolean;
  dnsName: string | null;
  on: boolean;
  /** https://<this machine>.ts.net when on. */
  url: string | null;
  /** Port 443 of your Tailscale address already points at something else. */
  elsewhere: string | null;
  error: string | null;
}

export const remoteAccessSchema = z.object({ enabled: z.boolean(), replace: z.boolean().optional() });

export interface SpeedTestResult {
  /** Download speed from the friend's server to this one, in megabits per second. */
  mbps: number;
  /** Round trip for a small request, in milliseconds. */
  latencyMs: number;
  bytes: number;
  seconds: number;
}

export const setupTmdbSchema = z.object({
  apiKey: z.string().trim().max(512),
  /** Skip validation against TMDB (offline setups). */
  skipValidation: z.boolean().optional(),
});
export const loginSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(256),
});

export interface Me {
  id: number;
  username: string;
  isAdmin: boolean;
  prefs: UserPrefs;
}

// ── Libraries ────────────────────────────────────────────────────────────

export const libraryInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  type: z.enum(['movies', 'shows']),
  paths: z.array(z.string().min(1).max(4096)).min(1).max(20),
});
export type LibraryInput = z.infer<typeof libraryInputSchema>;

export interface Library {
  id: number;
  name: string;
  type: LibraryType;
  paths: string[];
  itemCount: number;
  lastScannedAt: string | null;
  scan: ScanStatus | null;
}

/** Moving the cache folder (Admin → Settings → Storage). */
export interface CacheMoveStatus {
  state: 'idle' | 'moving' | 'done' | 'error';
  copiedBytes: number;
  totalBytes: number;
  message: string | null;
  /** Where it's going (null = the default folders). */
  target: string | null;
}

/** GET /api/admin/storage */
export interface StorageInfo {
  /** Database, artwork and subtitles. Moved from the opex Server settings (needs a restart). */
  dataDir: string;
  /** Resized images, transcodes, and the timeline thumbnails when moved. */
  cacheDir: string;
  /** Timeline thumbnails (in the data folder until the cache is moved). */
  trickplayDir: string;
  customCache: boolean;
  defaultCacheDir: string;
  dataFreeBytes: number | null;
  cacheFreeBytes: number | null;
  /** Run by the opex Server tray app, whose settings move the data folder. */
  managedByTray: boolean;
  move: CacheMoveStatus;
}

export interface ScanStatus {
  libraryId: number;
  state: 'queued' | 'scanning' | 'probing' | 'matching' | 'idle' | 'error';
  mode: 'full' | 'incremental';
  /** 0..1 or null when unknown */
  progress: number | null;
  filesSeen: number;
  filesTotal: number | null;
  message: string | null;
  startedAt: string | null;
}

export const scanRequestSchema = z.object({ mode: z.enum(['full', 'incremental']).default('incremental') });

export interface FsEntry {
  name: string;
  path: string;
  isDir: boolean;
}
export interface FsBrowseResponse {
  path: string | null;
  parent: string | null;
  entries: FsEntry[];
  roots: string[];
}

// ── Browse ───────────────────────────────────────────────────────────────

export const librarySortSchema = z.enum(['title', 'year', 'added', 'rating', 'runtime', 'lastWatched']);
export const libraryItemsQuerySchema = z.object({
  sort: librarySortSchema.default('title'),
  order: z.enum(['asc', 'desc']).default('asc'),
  genre: z.string().max(64).optional(),
  decade: z.coerce.number().int().min(1900).max(2100).optional(),
  watched: z.enum(['all', 'watched', 'unwatched', 'inprogress']).default('all'),
  resolution: z.enum(['4K', '1080p', '720p', 'SD']).optional(),
  hdr: z.enum(['any', 'hdr', 'sdr']).optional(),
  channels: z.enum(['stereo', '5.1', '7.1']).optional(),
  letter: z.string().max(1).optional(),
  cursor: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
export type LibraryItemsQuery = z.infer<typeof libraryItemsQuerySchema>;

export interface LibraryItemsResponse extends Paginated<ItemSummary> {
  /** Facets for filter UI. */
  genres: string[];
  decades: number[];
  /** First index of each letter in the current sort (title sort only). */
  letters: Record<string, number>;
}

export type HomeRowKind =
  | 'continue'
  | 'recent-movies'
  | 'recent-episodes'
  | 'watchlist'
  | 'playlists'
  | 'because'
  | 'gems';

export interface HomeRow {
  id: string;
  kind: HomeRowKind;
  title: string;
  layout: 'landscape' | 'poster';
  items: ItemSummary[];
  playlists?: PlaylistSummary[];
  /** Optional link target for "See all". */
  href?: string;
}

export interface HomeResponse {
  hero: ItemSummary[];
  rows: HomeRow[];
}

// ── Search ───────────────────────────────────────────────────────────────

export const searchQuerySchema = z.object({
  q: z.string().trim().max(200),
  type: z.enum(['all', 'films', 'tv', 'episodes', 'people']).default('all'),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
export interface SearchResponse {
  query: string;
  films: ItemSummary[];
  shows: ItemSummary[];
  episodes: ItemSummary[];
  people: PersonSummary[];
  counts: { films: number; shows: number; episodes: number; people: number };
}

/**
 * Recent searches. GET /api/search/recent → RecentSearch[] (newest first, max 10).
 * POST /api/search/recent body: recentSearchSchema (→ the updated list).
 * DELETE /api/search/recent?q= removes one; without q clears all.
 */
export const recentSearchSchema = z.object({ query: z.string().trim().min(1).max(200) });
export interface RecentSearch {
  query: string;
  searchedAt: string;
}

// ── Watch state ──────────────────────────────────────────────────────────

export const progressSchema = z.object({
  itemId: z.number().int().positive(),
  positionS: z.number().min(0),
  durationS: z.number().min(0),
  state: z.enum(['playing', 'paused', 'stopped', 'seeking']),
  sessionId: z.string().max(64).optional(),
  /** Client device id so the sender can ignore its own echo. */
  deviceId: z.string().max(64).optional(),
  /** True when the player hit the credits chapter. */
  creditsReached: z.boolean().optional(),
  /** Played from this playlist: the progress is the playlist's, not the title's. */
  playlistId: z.number().int().positive().optional(),
});
export type ProgressInput = z.infer<typeof progressSchema>;

export const watchedSchema = z.object({ watched: z.boolean() });

// ── Watchlist ────────────────────────────────────────────────────────────

export const watchlistQuerySchema = z.object({
  filter: z.enum(['all', 'films', 'tv', 'notstarted', 'inprogress']).default('all'),
  sort: z.enum(['added', 'title', 'release']).default('added'),
});
export interface WatchlistEntry {
  item: ItemSummary;
  addedAt: string;
  /** Shows fully watched / films watched are flagged, not dropped. */
  finished: boolean;
}

// ── Playlists ────────────────────────────────────────────────────────────

export const playlistInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).optional().nullable(),
});
export const playlistAddSchema = z.object({
  itemIds: z.array(z.number().int().positive()).min(1).max(500),
  /** Seasons/shows: keep as a single collapsed block. */
  collapsed: z.boolean().optional(),
});
export const playlistReorderSchema = z.object({
  /** Entry ids in their new order (must be the full set). */
  entryIds: z.array(z.number().int().positive()).min(1),
});
export const playlistRemoveSchema = z.object({ entryIds: z.array(z.number().int().positive()).min(1) });
export const playlistEntryPatchSchema = z.object({ collapsed: z.boolean() });
export const playlistResumeSchema = z.object({
  entryId: z.number().int().positive(),
  itemId: z.number().int().positive(),
});

export interface PlaylistCover {
  custom: ImageRef | null;
  /** Up to 4 posters for an auto mosaic. */
  mosaic: ImageRef[];
}

/** A playlist's own progress for one film/episode (separate from the title's watch state). */
export interface PlaylistItemProgress {
  positionS: number;
  durationS: number | null;
  watched: boolean;
}

export interface PlaylistSummary {
  id: number;
  name: string;
  description: string | null;
  itemCount: number;
  /** Films/episodes marked watched in this playlist. */
  watchedCount: number;
  totalRuntimeS: number;
  remainingS: number;
  cover: PlaylistCover;
  /** Uploaded/picked logo, shown over the background like a title's. */
  logo: ImageRef | null;
  /** Where Resume goes: the item, its playlist position, and whether it's part-watched. */
  next: { entryId: number; item: ItemSummary; positionS: number; durationS: number; started: boolean } | null;
  /** Background for wide cards and the playlist header: the custom one, else the next item's. */
  hero: ImageRef | null;
  /** Logo for wide cards: the custom one, else (with no custom background) the next item's title logo. */
  heroLogo: ImageRef | null;
  updatedAt: string;
}

export interface PlaylistEntryDto {
  id: number;
  position: number;
  collapsed: boolean;
  item: ItemSummary;
  /** For season/show entries: their episodes in order. */
  episodes: ItemSummary[];
  runtimeS: number;
  remainingS: number;
}

export interface PlaylistDetail extends PlaylistSummary {
  entries: PlaylistEntryDto[];
  resume: { entryId: number; itemId: number } | null;
  /** This playlist's progress by item id (films and episodes it has been played or marked). */
  progress: Record<number, PlaylistItemProgress>;
}

export interface QueueItem {
  entryId: number;
  item: ItemSummary;
}
export interface PlaylistQueue {
  playlistId: number;
  name: string;
  items: QueueItem[];
  /** Index into items to resume from. */
  resumeIndex: number;
  /** This playlist's progress by item id. */
  progress: Record<number, PlaylistItemProgress>;
}

/** Mark films/episodes watched or not in a playlist (whole entries and/or single episodes). */
export const playlistWatchedSchema = z.object({
  entryIds: z.array(z.number().int().positive()).max(5000).default([]),
  itemIds: z.array(z.number().int().positive()).max(5000).default([]),
  watched: z.boolean(),
});

/** Background/logo from TMDB artwork (a file path from the images listing). */
export const playlistArtSchema = z.object({
  slot: z.enum(['hero', 'logo']),
  tmdbPath: z.string().regex(/^\/[A-Za-z0-9_-]+\.(jpg|jpeg|png|svg|webp)$/),
});

export interface TmdbArtwork {
  posters: { path: string; url: string; width: number; height: number; language: string | null }[];
  backdrops: { path: string; url: string; width: number; height: number; language: string | null }[];
  logos: { path: string; url: string; width: number; height: number; language: string | null }[];
}

// ── Metadata admin ───────────────────────────────────────────────────────

export interface MatchCandidate {
  tmdbId: number;
  kind: 'movie' | 'show';
  title: string;
  year: number | null;
  overview: string | null;
  posterUrl: string | null;
  score: number;
}
export const matchSchema = z.object({ tmdbId: z.number().int().positive(), lock: z.boolean().default(true) });
export const itemPatchSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  sortTitle: z.string().trim().max(300).optional(),
  year: z.number().int().min(1870).max(2100).nullable().optional(),
  overview: z.string().max(10000).nullable().optional(),
  tagline: z.string().max(1000).nullable().optional(),
  lock: z.boolean().optional(),
  /** Shows: anime or not (null: go by TMDB). */
  anime: z.boolean().nullable().optional(),
});
export interface ArtworkOption {
  sourcePath: string;
  url: string;
  width: number | null;
  height: number | null;
  language: string | null;
  selected: boolean;
}
export const artworkSelectSchema = z.object({
  type: z.enum(['poster', 'backdrop', 'logo']),
  sourcePath: z.string().max(512),
});

export interface AttentionItem {
  /** Null for a file opex couldn't turn into a title at all (`unparsed`), or a problem with every file (ffprobe not running). */
  item: ItemSummary | null;
  reason: 'unmatched' | 'missing_file' | 'probe_failed' | 'damaged_file' | 'low_confidence' | 'unparsed' | 'subtitle_drift' | 'subtitle_mismatch' | 'subtitle_partial';
  detail: string;
  path: string | null;
  /** The file behind a `probe_failed` or `damaged_file` row (for Try again / Check again) or a `subtitle_drift` row (for Apply). */
  fileId?: number | null;
  /** The subtitle a `subtitle_drift` row is about, for Apply. */
  subKey?: string;
}

// ── Playback ─────────────────────────────────────────────────────────────

export const createSessionSchema = z.object({
  itemId: z.number().int().positive(),
  fileId: z.number().int().positive().optional(),
  profile: capabilityProfileSchema,
  quality: qualityIdSchema.default('auto'),
  /** Resolved bitrate when quality is auto (client measured). */
  measuredBps: z.number().positive().optional(),
  audioStreamId: z.number().int().positive().nullable().optional(),
  /** null = off; undefined = use prefs (forced/always logic). */
  subtitleStreamId: z.number().int().positive().nullable().optional(),
  startS: z.number().min(0).optional(),
  /** Replace an existing session (quality/audio switch). */
  replaceSessionId: z.string().max(64).optional(),
  deviceId: z.string().max(64).optional(),
  /** Played from this playlist: resume from the playlist's own progress. */
  playlistId: z.number().int().positive().optional(),
});
export type CreateSessionInput = z.infer<typeof createSessionSchema>;

/** POST /api/playback/sessions/:sid/subtitle-sync: the delay that lines subtitles up with the speech. */
export interface SubtitleSyncResult {
  /** A shift stood out clearly enough to apply. */
  matched: boolean;
  /** Seconds to delay the subtitles by (negative: earlier). */
  offsetS: number;
  /** 0–1: how clearly that shift beat every other. */
  confidence: number;
  /**
   * Multiplier for the cue times (1: none). Not 1 when the file was timed for another frame rate
   * and drifts as it plays. A cue shows at `time × speed + offsetS`.
   */
  speed?: number;
  /** Why nothing matched. */
  reason?: 'no_speech' | 'no_cues' | 'unclear';
}

/** Watch together: a room on this server where everyone's player follows the same play, pause and seek. */
export interface PartyMember {
  userId: number;
  name: string;
  isHost: boolean;
  /** Where their player is (s), as last reported. */
  positionS: number;
  /** Loading: with "wait for everyone" on, the room pauses until they catch up. */
  buffering: boolean;
}

export interface PartyState {
  code: string;
  itemId: number;
  title: string;
  hostId: number;
  playing: boolean;
  /** Position at `at` (server clock, ms); while playing it moves on in real time from there. */
  positionS: number;
  at: number;
  /** Goes up with every play, pause or seek. */
  rev: number;
  /** Pause everyone while someone's player is loading. */
  waitForAll: boolean;
  /** The room is paused for these people to catch up. */
  waitingFor: string[];
  members: PartyMember[];
  /** Server clock when this was sent (ms), to line clocks up. */
  now: number;
}

/** A room's link for other people: null when nobody off this network could open it. */
export interface PartyLink {
  url: string | null;
  /** 'tailnet': only people on your Tailscale network can open it. */
  reach: 'public' | 'tailnet' | null;
}

export const partyCreateSchema = z.object({ itemId: z.number().int().positive() });
export const partyControlSchema = z.object({
  action: z.enum(['play', 'pause', 'seek']),
  positionS: z.number().min(0).max(1e6),
});
export const partyReportSchema = z.object({
  positionS: z.number().min(0).max(1e6),
  buffering: z.boolean(),
});
export const partySettingsSchema = z.object({ waitForAll: z.boolean() });

/** A subtitle's stored timing on one file: shown at `cue time × speed + offsetS`. */
export interface SubtitleTiming {
  offsetS: number;
  speed: number;
  /** Set by hand, found by auto sync, or known from the download (its frame rate). */
  source: 'manual' | 'auto' | 'download';
  /** The frame rate the subtitle was made for, when known. */
  subFps: number | null;
}

/** PUT /api/playback/sessions/:sid/subtitle-timing: keep a subtitle's timing for this file. */
export const subtitleTimingSchema = z.object({
  streamId: z.number().int().positive(),
  offsetS: z.number().min(-600).max(600),
  speed: z.number().min(0.5).max(2),
  source: z.enum(['manual', 'auto']).default('manual'),
});

export interface TrackOption {
  streamId: number;
  label: string;
  language: string | null;
  codec: string;
  channels: number | null;
  isDefault: boolean;
  isForced: boolean;
  isSdh: boolean;
  external: boolean;
  /** Subtitle: image-based (forces transcode when chosen). */
  imageBased: boolean;
  /** Stream index inside the media file (ffprobe order); null for an external file. Native players select tracks by it. */
  streamIndex: number | null;
}

export interface SubtitleDelivery {
  streamId: number;
  label: string;
  language: string;
  /** VTT URL for direct play <track>, or null when delivered in HLS. */
  vttUrl: string | null;
  /** Original ASS/SSA script for styled rendering (JASSUB), else null. */
  assUrl: string | null;
  forced: boolean;
  default: boolean;
}

export interface TrickplayInfo {
  intervalS: number;
  tileWidth: number;
  tileHeight: number;
  columns: number;
  rows: number;
  count: number;
  /** Sprite sheet URL template with {index}. */
  urlTemplate: string;
}

export interface PlaybackSession {
  sessionId: string;
  itemId: number;
  fileId: number;
  mode: PlayMode;
  streamType: 'direct' | 'hls';
  url: string;
  durationS: number;
  startS: number;
  decision: Decision;
  reasons: Reason[];
  quality: z.infer<typeof qualityIdSchema>;
  resolvedQuality: Exclude<z.infer<typeof qualityIdSchema>, 'auto'>;
  audioTracks: TrackOption[];
  subtitleTracks: TrackOption[];
  selectedAudioId: number | null;
  selectedSubtitleId: number | null;
  subtitles: SubtitleDelivery[];
  chapters: Chapter[];
  trickplay: TrickplayInfo | null;
  /** Where credits start (chapter-based), else null. */
  creditsStartS: number | null;
  /** Detected end credits and the scenes during/after them (films), for "Skip to scene". */
  credits: { start: number; scenes: { start: number; end: number }[] } | null;
  /** Black bars baked into the picture (fractions of the frame per side), for "Crop bars". */
  pictureArea: { top: number; bottom: number; left: number; right: number } | null;
  /** Opening titles to offer "Skip intro" for (chapters or audio fingerprints), else null. */
  intro: { start: number; end: number } | null;
  /** A "previously on" before the intro (chapters, or a shared stretch at the top of each episode), else null. */
  recap?: { start: number; end: number } | null;
  /** JSON list of font URLs embedded in the file (MKV attachments), for styled ASS. */
  fontsUrl: string;
  /** The video's frame rate, for "Subtitles timed for" (null: unknown). */
  videoFps?: number | null;
  /** Stored timing per subtitle stream id (keys are stream ids). */
  subtitleTimings?: Record<string, SubtitleTiming>;
  item: ItemSummary;
  next: ItemSummary | null;
}

export interface StreamStats {
  sessionId: string;
  userId: number;
  username: string;
  item: ItemSummary;
  mode: PlayMode;
  summary: string;
  reasons: Reason[];
  hw: boolean;
  hwFallback: string | null;
  sourceVideo: string;
  targetVideo: string;
  sourceAudio: string;
  targetAudio: string;
  resolution: string;
  bitrate: number | null;
  positionS: number;
  state: 'playing' | 'paused' | 'idle';
  transcoding: boolean;
  segmentsReady: number;
  encodeFps: number | null;
  speed: number | null;
  startedAt: string;
  client: string;
}

// ── Admin ────────────────────────────────────────────────────────────────

export interface JobInfo {
  id: number;
  type: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  progress: number | null;
  error: string | null;
  label: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

/** One kind of background job in the queue (Admin → Dashboard → Jobs). */
export interface JobTypeSummary {
  type: string;
  /** "Timeline thumbnails" */
  label: string;
  /** What this work is for, in a sentence. */
  description: string;
  queued: number;
  running: number;
  failed: number;
  /** Queued jobs scheduled for later (a retry wait or a quota reset), not ready yet. */
  later: number;
  /** When the earliest queued job may start. */
  nextRunAt: string | null;
  /** How many of this type run at once. */
  concurrency: number;
  /** How long one took lately (seconds), for a time-left estimate. */
  avgS: number | null;
  /** Why none of these start now: someone is watching, or they wait for a set time. */
  paused: 'watching' | 'scheduled' | null;
}

export interface HwInfo {
  ffmpegPath: string;
  ffmpegVersion: string | null;
  gpu: string | null;
  nvenc: { h264: boolean; hevc: boolean };
  nvdec: { h264: boolean; hevc: boolean; av1: boolean; vp9: boolean };
  toneMapCuda: boolean;
  lastProbeAt: string | null;
  error: string | null;
}

export interface BenchmarkResult {
  encoder: string;
  fps: number | null;
  speed: number | null;
  ok: boolean;
  error: string | null;
}

export interface DashboardResponse {
  streams: StreamStats[];
  jobs: { queued: number; running: number; failed: number; recent: JobInfo[]; types: JobTypeSummary[]; active: JobInfo[]; paused: boolean };
  scans: ScanStatus[];
  cache: { transcodeBytes: number; artworkBytes: number; trickplayBytes: number; subtitleBytes: number; limitBytes: number };
  library: { movies: number; shows: number; episodes: number; files: number; unmatched: number };
  hw: HwInfo;
  version: string;
  uptimeS: number;
}

/** How this copy of opex was installed, which decides how it updates. */
export type UpdateInstallKind = 'windows' | 'linux' | 'docker' | 'other';

export interface UpdateInfo {
  current: string;
  latest: string | null;
  available: boolean;
  checkedAt: string | null;
  /** Release notes (Markdown) and the release page. */
  notes: string | null;
  notesUrl: string | null;
  publishedAt: string | null;
  /** The Windows installer's download link. */
  setupUrl: string | null;
  /** Why the last check failed. */
  error: string | null;
  kind: UpdateInstallKind;
  /** Windows: 'ready' once the new installer is downloaded and checked; it runs when an admin chooses. */
  install: { state: 'idle' | 'downloading' | 'ready' | 'installing' | 'error'; error: string | null };
  /** Streams playing now (they stop while opex restarts). */
  watching: number;
}

export interface LogEntry {
  time: string;
  level: string;
  msg: string;
  context?: Record<string, unknown>;
}

export const settingsPatchSchema = serverSettingsSchema.partial().extend({
  tmdbApiKey: z.string().max(512).optional(),
  openSubtitlesApiKey: z.string().max(256).optional(),
  openSubtitlesUsername: z.string().max(128).optional(),
  openSubtitlesPassword: z.string().max(256).optional(),
});
export interface SettingsResponse extends ServerSettings {
  tmdbApiKeySet: boolean;
  openSubtitlesApiKeySet: boolean;
  /** Signed-in account name (the password is never returned). */
  openSubtitlesUsername: string | null;
  openSubtitlesPasswordSet: boolean;
}

export const prefsPatchSchema = userPrefsSchema.partial();

export { serverSettingsSchema, userPrefsSchema };

// ── Discover (TMDB titles not necessarily in a library) ──────────────────

/** TMDB lists to browse: trending this week, popular now, top rated. */
export const discoverListSchema = z.enum(['trending', 'popular', 'top_rated']);
export type DiscoverList = z.infer<typeof discoverListSchema>;

export interface DiscoverResult {
  kind: 'movie' | 'show';
  tmdbId: number;
  title: string;
  year: number | null;
  overview: string | null;
  /** TMDB poster file path (send back when adding to the watchlist). */
  posterPath: string | null;
  /** TMDB poster (w342), loaded from TMDB's image CDN. */
  posterUrl: string | null;
  rating: number | null;
  /** The library item with this TMDB id, when you already have it. */
  inLibraryItemId: number | null;
  /** On your watchlist as a wanted title. */
  wanted: boolean;
  /** Found through AniList (the search named it by another title, such as its romaji name). */
  via?: 'anilist';
}

/** An AniList search result opex can't tie to a TMDB title: shown with a link, not addable. */
export interface AnimeSearchResult {
  anilistId: number;
  title: string;
  /** Its other main name (romaji when the title is English, or the other way round). */
  altTitle: string | null;
  year: number | null;
  /** TV, MOVIE, OVA, ONA, SPECIAL, … */
  format: string | null;
  episodes: number | null;
  /** AniList cover, loaded from AniList's image server. */
  posterUrl: string | null;
  url: string;
}

/** GET /api/discover/anime: AniList's answer to a search, when "Anime from AniList" is on. */
export interface AnimeDiscoverResponse {
  enabled: boolean;
  /** Shows the anime ID list ties to TMDB (addable to Wanted like any TMDB result). */
  mapped: DiscoverResult[];
  other: AnimeSearchResult[];
}

/** A film or show from TMDB that may not be in a library (the info page for wanted titles). */
export interface TmdbTitle {
  kind: 'movie' | 'show';
  tmdbId: number;
  title: string;
  year: number | null;
  overview: string | null;
  tagline: string | null;
  genres: string[];
  runtimeMin: number | null;
  certification: string | null;
  rating: number | null;
  /** Shows: number of seasons. */
  seasonCount: number | null;
  /** Director (films) or creators (shows). */
  credit: string | null;
  posterPath: string | null;
  posterUrl: string | null;
  backdropUrl: string | null;
  logoUrl: string | null;
  cast: { tmdbId: number; name: string; character: string | null; profileUrl: string | null }[];
  inLibraryItemId: number | null;
  wanted: boolean;
}

export interface WantedEntry {
  kind: 'movie' | 'show';
  tmdbId: number;
  title: string;
  year: number | null;
  overview: string | null;
  posterUrl: string | null;
  addedAt: string;
  inLibraryItemId: number | null;
}

export const wantedInputSchema = z.object({
  kind: z.enum(['movie', 'show']),
  tmdbId: z.number().int().positive(),
  title: z.string().min(1).max(300),
  year: z.number().int().min(1870).max(2100).nullable().optional(),
  overview: z.string().max(4000).nullable().optional(),
  /** TMDB file path, e.g. "/abc.jpg". */
  posterPath: z
    .string()
    .regex(/^\/[A-Za-z0-9._-]+$/)
    .nullable()
    .optional(),
});
export type WantedInput = z.infer<typeof wantedInputSchema>;

// ── Watch history import (e.g. from Plex) ────────────────────────────────

const historyBase = {
  title: z.string().max(500),
  watched: z.boolean(),
  positionS: z.number().min(0),
  durationS: z.number().min(0).nullable().optional(),
  lastViewedAt: z.string().max(40).nullable().optional(),
};
export const historyEntrySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('movie'), year: z.number().int().nullable().optional(), tmdbId: z.number().int().nullable().optional(), imdbId: z.string().max(20).nullable().optional(), ...historyBase }),
  z.object({
    kind: z.literal('episode'),
    showTitle: z.string().max(500),
    showYear: z.number().int().nullable().optional(),
    showTmdbId: z.number().int().nullable().optional(),
    showImdbId: z.string().max(20).nullable().optional(),
    showTvdbId: z.number().int().nullable().optional(),
    season: z.number().int().min(0),
    episode: z.number().int().min(0),
    ...historyBase,
  }),
]);
export type HistoryEntry = z.infer<typeof historyEntrySchema>;
export const historyImportSchema = z.object({
  source: z.string().max(40).optional(),
  entries: z.array(historyEntrySchema).max(50_000),
  /** Report what would change without writing. */
  dryRun: z.boolean().optional(),
});
export interface HistoryImportResult {
  matched: number;
  applied: number;
  /** opex already has a newer play of these. */
  keptNewer: number;
  unmatched: string[];
}

// ── Intros and credits (Settings → Server → Intros & credits) ─────────────

/** How a marker was found (see the server's library/intro.ts). Hand-set and template markers stay put. */
export type MarkerSource = 'chapter' | 'audio' | 'video' | 'audio+video' | 'manual' | 'template';

export interface IntroShowSummary {
  showId: number;
  title: string;
  posterId: number | null;
  episodes: number;
  /** Episodes with an intro. */
  intro: number;
  /** Episodes with end credits. */
  credits: number;
  /** Checked, and no intro found. */
  notFound: number;
  /** Not checked yet. */
  unchecked: number;
  /** Set by hand, or found from a hand-set one. */
  manual: number;
}

export interface IntroShowsResponse {
  shows: IntroShowSummary[];
  /** Seasons waiting for (or in) an intro job. */
  queued: number;
  /** Episodes still to be read: new ones, and (once, after 1.0.7) those not settled before. */
  toRead: number;
}

export interface IntroEpisode {
  fileId: number;
  itemId: number;
  season: number;
  episode: number | null;
  title: string;
  durationS: number;
  intro: { start: number; end: number; source: MarkerSource } | null;
  recap?: { start: number; end: number; source: MarkerSource } | null;
  credits: { start: number; source: MarkerSource } | null;
  checked: boolean;
  /** Its prints are stored (so it can be compared without reading the file). */
  printed: boolean;
  /** Where the stored head prints end: a template can only be taken from inside them. */
  headEndS: number | null;
}

export interface IntroShowResponse {
  showId: number;
  title: string;
  seasons: { season: number; episodes: IntroEpisode[] }[];
}

const markerRange = z.object({ start: z.number().min(0), end: z.number().min(0) }).refine((r) => r.end > r.start, 'end must be after start');

/** PUT /api/admin/intros/files/:fileId: set markers by hand (null: none), or hand them back to detection. */
export const introMarkerSchema = z.object({
  intro: markerRange.nullable().optional(),
  recap: markerRange.nullable().optional(),
  credits: z.object({ start: z.number().min(0) }).nullable().optional(),
  reset: z.array(z.enum(['intro', 'recap', 'credits'])).optional(),
});
export type IntroMarkerInput = z.infer<typeof introMarkerSchema>;

/** POST /api/admin/intros/files/:fileId/apply: look for this episode's marker in the other episodes. */
export const introApplySchema = z.object({
  part: z.enum(['intro', 'credits']),
  scope: z.enum(['season', 'show']),
});
export type IntroApplyInput = z.infer<typeof introApplySchema>;

export interface IntroApplyResult {
  found: number;
  missed: number;
  /** Set by hand already, or not read yet. */
  skipped: number;
}
