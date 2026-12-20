import { sql } from 'drizzle-orm';
import {
  blob,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

const now = sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;

/**
 * How an intro or credits marker was found: a chapter name, audio and/or picture shared with
 * neighbouring episodes, set by hand, or found from a hand-set one in another episode
 * ("template"). Hand-set and template markers are never replaced by automatic detection.
 */
export type MarkerSource = 'chapter' | 'audio' | 'video' | 'audio+video' | 'manual' | 'template';
export type CreditsSource = MarkerSource;
export type IntroMarker = { start: number; end: number; source: MarkerSource };

export const users = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  username: text('username').notNull().unique(),
  passwordHash: text('password_hash'),
  isAdmin: integer('is_admin', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull().default(now),
  /** Libraries this user may see; null = all. Admins always see every library. */
  libraryIds: text('library_ids', { mode: 'json' }).$type<number[]>(),
  /** The oldest age rating (as an age, see ratingAge) this user may watch; null = no limit. */
  maxAge: integer('max_age'),
  /** With a limit, also hide titles that have no rating. */
  hideUnrated: integer('hide_unrated', { mode: 'boolean' }).notNull().default(false),
  /**
   * Set for a "shadow" account: someone on a linked friend's server watching through that link.
   * It has no password, can't sign in, and is deleted with the link.
   */
  remoteLinkId: integer('remote_link_id').references(() => federationLinks.id, { onDelete: 'cascade' }),
  /** The person's user id on the friend's server. */
  remoteUserKey: text('remote_user_key'),
  /** Name to show for a shadow account (their username on the friend's server). */
  displayName: text('display_name'),
}, (t) => [uniqueIndex('users_remote_idx').on(t.remoteLinkId, t.remoteUserKey)]);

export const authSessions = sqliteTable(
  'auth_sessions',
  {
    id: text('id').primaryKey(), // sha256(token)
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: text('created_at').notNull().default(now),
    lastSeenAt: text('last_seen_at').notNull().default(now),
    expiresAt: text('expires_at').notNull(),
    userAgent: text('user_agent'),
    /** The address it was last used from. */
    ip: text('ip'),
  },
  (t) => [index('auth_sessions_user_idx').on(t.userId)],
);

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value', { mode: 'json' }).notNull(),
});

export const libraries = sqliteTable('libraries', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  type: text('type', { enum: ['movies', 'shows'] }).notNull(),
  paths: text('paths', { mode: 'json' }).$type<string[]>().notNull(),
  createdAt: text('created_at').notNull().default(now),
  lastScannedAt: text('last_scanned_at'),
});

export const images = sqliteTable(
  'images',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    type: text('type', { enum: ['poster', 'backdrop', 'logo', 'still', 'profile', 'cover'] }).notNull(),
    /** TMDB file path ("/abc.jpg") or "upload:<hash>" for custom images. */
    sourcePath: text('source_path').notNull(),
    localPath: text('local_path'),
    width: integer('width'),
    height: integer('height'),
    blurhash: text('blurhash'),
    language: text('language'),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [uniqueIndex('images_source_idx').on(t.sourcePath, t.type)],
);

export const items = sqliteTable(
  'items',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    libraryId: integer('library_id')
      .notNull()
      .references(() => libraries.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['movie', 'show', 'season', 'episode'] }).notNull(),
    parentId: integer('parent_id'),
    showId: integer('show_id'),
    seasonNumber: integer('season_number'),
    episodeNumber: integer('episode_number'),
    episodeEnd: integer('episode_end'),
    title: text('title').notNull(),
    sortTitle: text('sort_title').notNull(),
    originalTitle: text('original_title'),
    year: integer('year'),
    overview: text('overview'),
    tagline: text('tagline'),
    releaseDate: text('release_date'),
    runtimeMin: integer('runtime_min'),
    rating: real('rating'),
    certification: text('certification'),
    genres: text('genres', { mode: 'json' }).$type<string[]>().notNull().default(sql`'[]'`),
    studios: text('studios', { mode: 'json' }).$type<string[]>().notNull().default(sql`'[]'`),
    tmdbId: integer('tmdb_id'),
    imdbId: text('imdb_id'),
    /** Films: the TMDB collection (0: checked, none; null: not checked yet). */
    collectionId: integer('collection_id'),
    collectionName: text('collection_name'),
    /** Shows: anime going by TMDB (Animation, and Japanese or from Japan). */
    animeAuto: integer('anime_auto', { mode: 'boolean' }).notNull().default(false),
    /** Shows: the admin's own say on whether it's anime (null: go by animeAuto). */
    anime: integer('anime', { mode: 'boolean' }),
    posterId: integer('poster_id').references(() => images.id, { onDelete: 'set null' }),
    backdropId: integer('backdrop_id').references(() => images.id, { onDelete: 'set null' }),
    logoId: integer('logo_id').references(() => images.id, { onDelete: 'set null' }),
    stillId: integer('still_id').references(() => images.id, { onDelete: 'set null' }),
    matchState: text('match_state', { enum: ['pending', 'matched', 'unmatched', 'locked'] })
      .notNull()
      .default('pending'),
    matchConfidence: real('match_confidence'),
    /** Stable key from the parsed path, e.g. "movie:avatar:2009" or "show:breaking bad". */
    folderKey: text('folder_key'),
    /** Parsed hints used for matching. */
    hints: text('hints', { mode: 'json' }).$type<Record<string, unknown>>(),
    metadataUpdatedAt: text('metadata_updated_at'),
    addedAt: text('added_at').notNull().default(now),
    updatedAt: text('updated_at').notNull().default(now),
  },
  (t) => [
    index('items_library_kind_idx').on(t.libraryId, t.kind),
    index('items_parent_idx').on(t.parentId),
    index('items_show_idx').on(t.showId, t.seasonNumber, t.episodeNumber),
    index('items_tmdb_idx').on(t.tmdbId, t.kind),
    index('items_collection_idx').on(t.collectionId),
    index('items_folder_key_idx').on(t.libraryId, t.folderKey),
    index('items_added_idx').on(t.addedAt),
  ],
);

export const mediaFiles = sqliteTable(
  'media_files',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    itemId: integer('item_id').references(() => items.id, { onDelete: 'set null' }),
    libraryId: integer('library_id')
      .notNull()
      .references(() => libraries.id, { onDelete: 'cascade' }),
    path: text('path').notNull().unique(),
    size: integer('size').notNull(),
    mtime: integer('mtime').notNull(),
    container: text('container'),
    duration: real('duration'),
    bitrate: integer('bitrate'),
    chapters: text('chapters', { mode: 'json' }).$type<{ start: number; end: number; title: string | null }[]>(),
    /** Video keyframe times in seconds (remux segment planning). */
    keyframes: text('keyframes', { mode: 'json' }).$type<number[]>(),
    probeState: text('probe_state', { enum: ['pending', 'done', 'failed'] }).notNull().default('pending'),
    probeError: text('probe_error'),
    trickplay: text('trickplay', { mode: 'json' }).$type<{
      intervalS: number;
      tileWidth: number;
      tileHeight: number;
      columns: number;
      rows: number;
      count: number;
      sheets: number;
    }>(),
    missingSince: text('missing_since'),
    addedAt: text('added_at').notNull().default(now),
    /** Intro (opening titles) range in seconds, from chapters or audio fingerprints. */
    intro: text('intro', { mode: 'json' }).$type<IntroMarker>(),
    /** A "previously on" before the intro (D9), found with it. */
    recap: text('recap', { mode: 'json' }).$type<IntroMarker>(),
    introCheckedAt: text('intro_checked_at'),
    /** End credits: where they start, and any scenes during/after them (mid- and post-credits). */
    credits: text('credits', { mode: 'json' }).$type<{ start: number; scenes: { start: number; end: number }[]; source: CreditsSource }>(),
    creditsCheckedAt: text('credits_checked_at'),
    /** Black bars baked into the picture (fractions of the frame on each side), from the thumbnails. */
    pictureArea: text('picture_area', { mode: 'json' }).$type<{ top: number; bottom: number; left: number; right: number }>(),
  },
  (t) => [index('media_files_item_idx').on(t.itemId), index('media_files_library_idx').on(t.libraryId)],
);

export const mediaStreams = sqliteTable(
  'media_streams',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    fileId: integer('file_id')
      .notNull()
      .references(() => mediaFiles.id, { onDelete: 'cascade' }),
    idx: integer('idx').notNull(),
    type: text('type', { enum: ['video', 'audio', 'subtitle'] }).notNull(),
    codec: text('codec').notNull(),
    codecTag: text('codec_tag'),
    profile: text('profile'),
    level: integer('level'),
    bitDepth: integer('bit_depth'),
    width: integer('width'),
    height: integer('height'),
    fps: real('fps'),
    interlaced: integer('interlaced', { mode: 'boolean' }),
    hdr: text('hdr', { enum: ['sdr', 'hdr10', 'hdr10plus', 'hlg', 'dv'] }),
    dvProfile: integer('dv_profile'),
    dvBlCompat: integer('dv_bl_compat'),
    channels: integer('channels'),
    channelLayout: text('channel_layout'),
    language: text('language'),
    title: text('title'),
    isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
    isForced: integer('is_forced', { mode: 'boolean' }).notNull().default(false),
    isSdh: integer('is_sdh', { mode: 'boolean' }).notNull().default(false),
    externalPath: text('external_path'),
    bitrate: integer('bitrate'),
  },
  (t) => [index('media_streams_file_idx').on(t.fileId)],
);

export const people = sqliteTable(
  'people',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    tmdbId: integer('tmdb_id').unique(),
    name: text('name').notNull(),
    profileImageId: integer('profile_image_id').references(() => images.id, { onDelete: 'set null' }),
    biography: text('biography'),
    birthday: text('birthday'),
    placeOfBirth: text('place_of_birth'),
    knownFor: text('known_for'),
    detailsFetchedAt: text('details_fetched_at'),
  },
  (t) => [index('people_name_idx').on(t.name)],
);

export const itemPeople = sqliteTable(
  'item_people',
  {
    itemId: integer('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    personId: integer('person_id')
      .notNull()
      .references(() => people.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['cast', 'crew'] }).notNull(),
    character: text('character'),
    job: text('job'),
    ord: integer('ord').notNull().default(0),
  },
  (t) => [index('item_people_item_idx').on(t.itemId), index('item_people_person_idx').on(t.personId)],
);

export const itemImages = sqliteTable(
  'item_images',
  {
    itemId: integer('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    imageId: integer('image_id')
      .notNull()
      .references(() => images.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.itemId, t.imageId] })],
);

// ── User-specific tables: every one has user_id ─────────────────────────

export const userItemState = sqliteTable(
  'user_item_state',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    itemId: integer('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    positionS: real('position_s').notNull().default(0),
    durationS: real('duration_s').notNull().default(0),
    watched: integer('watched', { mode: 'boolean' }).notNull().default(false),
    watchedAt: text('watched_at'),
    playCount: integer('play_count').notNull().default(0),
    lastPlayedAt: text('last_played_at'),
    hiddenFromContinue: integer('hidden_from_continue', { mode: 'boolean' }).notNull().default(false),
    updatedAt: text('updated_at').notNull().default(now),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.itemId] }),
    index('user_item_state_recent_idx').on(t.userId, t.lastPlayedAt),
  ],
);

export const watchlist = sqliteTable(
  'watchlist',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    itemId: integer('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    addedAt: text('added_at').notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.userId, t.itemId] })],
);

/** Watchlist entries for TMDB titles that are not in any library (yet). */
export const wanted = sqliteTable(
  'wanted',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['movie', 'show'] }).notNull(),
    tmdbId: integer('tmdb_id').notNull(),
    title: text('title').notNull(),
    year: integer('year'),
    posterPath: text('poster_path'),
    overview: text('overview'),
    addedAt: text('added_at').notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.userId, t.kind, t.tmdbId] })],
);

/** A user's subtitle choice for one series (overrides their default for its episodes). */
export const showPrefs = sqliteTable(
  'show_prefs',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    showId: integer('show_id')
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    subtitleMode: text('subtitle_mode', { enum: ['off', 'forced', 'always'] }).notNull(),
    subtitleLanguage: text('subtitle_language'),
    updatedAt: text('updated_at').notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.userId, t.showId] })],
);

/** OpenSubtitles search results per file and language (found / none / error). */
export const subtitleSearches = sqliteTable(
  'subtitle_searches',
  {
    fileId: integer('file_id')
      .notNull()
      .references(() => mediaFiles.id, { onDelete: 'cascade' }),
    language: text('language').notNull(),
    state: text('state', { enum: ['found', 'none', 'error'] }).notNull(),
    detail: text('detail'),
    checkedAt: text('checked_at').notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.fileId, t.language] })],
);

export const playlists = sqliteTable(
  'playlists',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    coverImageId: integer('cover_image_id').references(() => images.id, { onDelete: 'set null' }),
    logoImageId: integer('logo_image_id').references(() => images.id, { onDelete: 'set null' }),
    resumeEntryId: integer('resume_entry_id'),
    resumeItemId: integer('resume_item_id'),
    createdAt: text('created_at').notNull().default(now),
    updatedAt: text('updated_at').notNull().default(now),
  },
  (t) => [index('playlists_user_idx').on(t.userId)],
);

export const playlistEntries = sqliteTable(
  'playlist_entries',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    playlistId: integer('playlist_id')
      .notNull()
      .references(() => playlists.id, { onDelete: 'cascade' }),
    itemId: integer('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    position: real('position').notNull(),
    collapsed: integer('collapsed', { mode: 'boolean' }).notNull().default(false),
    addedAt: text('added_at').notNull().default(now),
  },
  (t) => [index('playlist_entries_playlist_idx').on(t.playlistId, t.position)],
);

export const userPrefs = sqliteTable('user_prefs', {
  userId: integer('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  prefs: text('prefs', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
});

export const searchHistory = sqliteTable(
  'search_history',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    query: text('query').notNull(),
    searchedAt: text('searched_at').notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.userId, t.query] })],
);

export const jobs = sqliteTable(
  'jobs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    type: text('type').notNull(),
    payload: text('payload', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    /** De-duplication key: a queued/running job with the same key isn't enqueued twice. */
    dedupeKey: text('dedupe_key'),
    status: text('status', { enum: ['queued', 'running', 'done', 'failed'] }).notNull().default('queued'),
    priority: integer('priority').notNull().default(0),
    attempts: integer('attempts').notNull().default(0),
    runAfter: text('run_after').notNull().default(now),
    progress: real('progress'),
    error: text('error'),
    createdAt: text('created_at').notNull().default(now),
    startedAt: text('started_at'),
    finishedAt: text('finished_at'),
  },
  (t) => [index('jobs_status_idx').on(t.status, t.priority, t.runAfter), index('jobs_dedupe_idx').on(t.dedupeKey)],
);

export type User = typeof users.$inferSelect;
export type Library = typeof libraries.$inferSelect;
export type Item = typeof items.$inferSelect;
export type NewItem = typeof items.$inferInsert;
export type MediaFile = typeof mediaFiles.$inferSelect;
export type MediaStream = typeof mediaStreams.$inferSelect;
export type Image = typeof images.$inferSelect;
export type Job = typeof jobs.$inferSelect;
/** A playlist's own progress per film/episode (separate from user_item_state). */
export const playlistProgress = sqliteTable(
  'playlist_progress',
  {
    playlistId: integer('playlist_id')
      .notNull()
      .references(() => playlists.id, { onDelete: 'cascade' }),
    itemId: integer('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    positionS: real('position_s').notNull().default(0),
    durationS: real('duration_s'),
    watched: integer('watched', { mode: 'boolean' }).notNull().default(false),
    lastPlayedAt: text('last_played_at'),
    updatedAt: text('updated_at').notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.playlistId, t.itemId] })],
);

export type Playlist = typeof playlists.$inferSelect;
export type PlaylistEntry = typeof playlistEntries.$inferSelect;

/** Releases opex sent to qBittorrent (see src/downloads). */
export const downloads = sqliteTable(
  'downloads',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    kind: text('kind', { enum: ['movie', 'show'] }).notNull(),
    tmdbId: integer('tmdb_id').notNull(),
    title: text('title').notNull(),
    year: integer('year'),
    season: integer('season'),
    episode: integer('episode'),
    releaseTitle: text('release_title').notNull(),
    indexer: text('indexer'),
    size: integer('size').notNull().default(0),
    hash: text('hash').notNull(),
    state: text('state').notNull().default('adding'),
    progress: real('progress').notNull().default(0),
    /** Library folder the files are moved into. */
    targetPath: text('target_path'),
    /** Files renamed and moved into the library (done once, as soon as the file list is known). */
    placed: integer('placed', { mode: 'boolean' }).notNull().default(false),
    /** Planned files: torrent index → library path. */
    files: text('files', { mode: 'json' }).$type<PlannedFile[]>(),
    error: text('error'),
    addedAt: text('added_at').notNull().default(now),
    completedAt: text('completed_at'),
  },
  (t) => [uniqueIndex('downloads_hash_unique').on(t.hash)],
);

export interface PlannedFile {
  /** Index in the torrent's file list. */
  index: number;
  /** Path inside the torrent as qBittorrent first reported it. */
  original: string;
  /** Path relative to the save path after renaming. */
  renamed: string;
  /** Absolute path as opex sees it once in place. */
  local: string;
  size: number;
  season: number | null;
  episode: number | null;
  /** Subtitles that travel with a video. */
  sidecar?: boolean;
}

export type Download = typeof downloads.$inferSelect;

// ── Linked servers ──────────────────────────────────────────────────────────
// This server shares with a friend's: share_invites (one-time codes) → federation_links (one per
// friend's server, holding a hashed token). This server watches a friend's: remote_servers.

export const shareInvites = sqliteTable('share_invites', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  /** What this server's admin calls the friend. */
  name: text('name').notNull(),
  /** How this server introduces itself to the friend. */
  sharerName: text('sharer_name').notNull(),
  libraryIds: text('library_ids', { mode: 'json' }).$type<number[]>().notNull(),
  codeHash: text('code_hash').notNull().unique(),
  createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: text('created_at').notNull().default(now),
  expiresAt: text('expires_at').notNull(),
  usedAt: text('used_at'),
});

export const federationLinks = sqliteTable('federation_links', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  /** The friend's server's own name for itself, reported when it accepted. */
  remoteName: text('remote_name'),
  libraryIds: text('library_ids', { mode: 'json' }).$type<number[]>().notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  createdAt: text('created_at').notNull().default(now),
  lastSeenAt: text('last_seen_at'),
});

export const remoteServers = sqliteTable('remote_servers', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  url: text('url').notNull(),
  /** Bearer token for the friend's server. Never sent to browsers. */
  token: text('token').notNull(),
  /** A router share's self-signed certificate, pinned (null for normal HTTPS, e.g. Funnel). */
  certPem: text('cert_pem'),
  /** The libraries shared with us, as last reported: [{ id, name, type }]. */
  libraries: text('libraries', { mode: 'json' }).$type<{ id: number; name: string; type: 'movies' | 'shows' }[]>().notNull(),
  createdAt: text('created_at').notNull().default(now),
  lastSeenAt: text('last_seen_at'),
  lastError: text('last_error'),
  /** The opex version their server last reported (null until it has been asked). */
  version: text('version'),
});

/**
 * Watchlist entries for a friend's titles (joined libraries or their server's pages). Kept here,
 * with the friend's item id and a copy of its card, so the Watchlist can show it while the
 * friend is offline; the copy is refreshed whenever the title passes through.
 */
export const remoteWatchlist = sqliteTable(
  'remote_watchlist',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    serverId: integer('server_id')
      .notNull()
      .references(() => remoteServers.id, { onDelete: 'cascade' }),
    itemId: integer('item_id').notNull(),
    /** The title's card (an ItemSummary) as the friend's server last described it. */
    summary: text('summary').notNull(),
    addedAt: text('added_at').notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.userId, t.serverId, t.itemId] })],
);

/** A subtitle's timing for one file: delay and frame-rate speed, for everyone who plays it. */
export const subtitleTiming = sqliteTable(
  'subtitle_timing',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    fileId: integer('file_id')
      .notNull()
      .references(() => mediaFiles.id, { onDelete: 'cascade' }),
    /** `file:<name>` for a subtitle file, `idx:<n>` for an embedded track. */
    subKey: text('sub_key').notNull(),
    offsetS: real('offset_s').notNull().default(0),
    speed: real('speed').notNull().default(1),
    /** The frame rate the subtitle was made for, when known (OpenSubtitles says). */
    subFps: real('sub_fps'),
    source: text('source', { enum: ['manual', 'auto', 'download'] }).notNull().default('manual'),
    updatedAt: text('updated_at').notNull().default(now),
  },
  (t) => [uniqueIndex('subtitle_timing_key_idx').on(t.fileId, t.subKey)],
);

/** A background timing check of a subtitle file (Needs attention offers the fix). */
export const subtitleChecks = sqliteTable(
  'subtitle_checks',
  {
    fileId: integer('file_id')
      .notNull()
      .references(() => mediaFiles.id, { onDelete: 'cascade' }),
    subKey: text('sub_key').notNull(),
    /**
     * ok: lines up; drift: two samples agreed on the fix below; unsure: they didn't agree;
     * mismatch: three looks lined up nowhere (likely another episode's or cut's file);
     * partial: the file covers only part of the video (half of a CD1/CD2 pair, or cut off).
     */
    state: text('state', { enum: ['ok', 'drift', 'unsure', 'mismatch', 'partial'] }).notNull(),
    offsetS: real('offset_s').notNull().default(0),
    speed: real('speed').notNull().default(1),
    checkedAt: text('checked_at')
      .notNull()
      .$defaultFn(() => new Date().toISOString()),
  },
  (t) => [primaryKey({ columns: [t.fileId, t.subKey] })],
);

/**
 * The opt-in "Check files" scan (D15): whether a video file looks damaged. Kept per file with the
 * size it had, so a file that's replaced is looked at again; files without a row are still to do.
 */
export const fileChecks = sqliteTable('file_checks', {
  fileId: integer('file_id')
    .primaryKey()
    .references(() => mediaFiles.id, { onDelete: 'cascade' }),
  /** ok; holes: stretches of zero bytes; unreadable: won't open; black / undecodable: what the sampled frames showed. */
  state: text('state', { enum: ['ok', 'holes', 'unreadable', 'black', 'undecodable'] }).notNull(),
  /** Plain words for Needs attention. */
  detail: text('detail'),
  /** The file's size when it was checked. */
  size: integer('size').notNull(),
  checkedAt: text('checked_at')
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export type ShareInvite = typeof shareInvites.$inferSelect;
export type FederationLink = typeof federationLinks.$inferSelect;
export type RemoteServer = typeof remoteServers.$inferSelect;

/** Resource usage every 10 seconds (Settings → Server → Usage), kept 7 days. */
export const usageSamples = sqliteTable('usage_samples', {
  t: integer('t').primaryKey(),
  cpuSys: real('cpu_sys'),
  cpuOpex: real('cpu_opex'),
  memSys: integer('mem_sys'),
  memOpex: integer('mem_opex'),
  netInSys: real('net_in_sys'),
  netOutSys: real('net_out_sys'),
  netInOpex: real('net_in_opex'),
  netOutOpex: real('net_out_opex'),
  gpuEncSys: real('gpu_enc_sys'),
  gpuEncOpex: real('gpu_enc_opex'),
  gpuDecSys: real('gpu_dec_sys'),
  gpuDecOpex: real('gpu_dec_opex'),
});

/** Audio fingerprints (Chromaprint) and frame hashes (dHash, 2 per second) of an episode's start and end. */
export const episodePrints = sqliteTable(
  'episode_prints',
  {
    fileId: integer('file_id')
      .notNull()
      .references(() => mediaFiles.id, { onDelete: 'cascade' }),
    part: text('part', { enum: ['head', 'tail'] }).notNull(),
    /** Where in the file the part starts (s). */
    startS: real('start_s').notNull(),
    audio: blob('audio', { mode: 'buffer' }),
    video: blob('video', { mode: 'buffer' }),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.fileId, t.part] })],
);
export type EpisodePrints = typeof episodePrints.$inferSelect;
