/** The sections of Settings: your own first, then (for admins) the server's. */
export const USER_SECTIONS = [
  { id: 'playback', label: 'Playback', description: 'Languages, quality and what happens while you watch.' },
  { id: 'subtitles', label: 'Subtitles', description: 'How subtitles look, on every device you watch on.' },
  { id: 'home', label: 'Home', description: 'The rows on your Home page, and the lists on Search.' },
  { id: 'appearance', label: 'Appearance', description: 'How opex looks.' },
  { id: 'friends', label: 'Friends', description: 'Friends’ servers you can watch, and how their libraries show.' },
  { id: 'account', label: 'Account', description: 'Where you’re signed in.' },
  { id: 'experimental', label: 'Experimental', description: 'Features that are still being worked on.' },
] as const;

export const SERVER_SECTIONS = [
  { id: 'overview', label: 'Overview', description: 'What the server is doing right now.' },
  { id: 'libraries', label: 'Library & storage', description: 'The folders opex scans, how titles are matched, and where opex keeps its data.' },
  { id: 'users', label: 'Users', description: 'Who can sign in, and which libraries each person sees.' },
  { id: 'sharing', label: 'Friends & sharing', description: 'Friends’ servers you watch, and who can watch yours.' },
  { id: 'attention', label: 'Needs attention', description: 'Files opex couldn’t match or read.' },
  { id: 'downloads', label: 'Downloads', description: 'Release search, the torrent client and where downloads go.' },
  { id: 'transcoding', label: 'Transcoding', description: 'Converting video for devices that can’t play a file as it is.' },
  { id: 'intros', label: 'Intros & credits', description: 'Which episodes have their intro and end credits found, and setting them by hand.' },
  { id: 'opensubtitles', label: 'OpenSubtitles', description: 'Downloading subtitles your files don’t have.' },
  { id: 'remote', label: 'Remote access & security', description: 'Reaching opex away from home, and signing in.' },
  { id: 'backups', label: 'Backups', description: 'Saved copies of the database, restoring one, and keeping it tidy.' },
  { id: 'usage', label: 'Usage', description: 'CPU, memory, network and GPU, for this machine and for opex.' },
  { id: 'logs', label: 'Logs', description: 'What the server has been doing.' },
] as const;

export type UserSectionId = (typeof USER_SECTIONS)[number]['id'];
export type ServerSectionId = (typeof SERVER_SECTIONS)[number]['id'];
export type SectionId = UserSectionId | ServerSectionId;

export const SECTION_IDS: readonly SectionId[] = [...USER_SECTIONS, ...SERVER_SECTIONS].map((s) => s.id);

/** Sections that were merged into others (old links keep working). */
export const SECTION_ALIASES: Record<string, SectionId> = {
  metadata: 'libraries',
  storage: 'libraries',
};

export function isServerSection(id: SectionId): id is ServerSectionId {
  return SERVER_SECTIONS.some((s) => s.id === id);
}

export function sectionMeta(id: SectionId): { id: SectionId; label: string; description: string } {
  return [...USER_SECTIONS, ...SERVER_SECTIONS].find((s) => s.id === id)!;
}

/** Where the old Admin page's tabs live now (old links and bookmarks to /admin?tab=… keep working). */
export const ADMIN_TAB_SECTION: Record<string, ServerSectionId> = {
  dashboard: 'overview',
  libraries: 'libraries',
  users: 'users',
  sharing: 'sharing',
  attention: 'attention',
  downloads: 'downloads',
  settings: 'transcoding',
  logs: 'logs',
};

/**
 * What "Search settings" finds: every setting's name (and a few other words people might type),
 * with the section it's in.
 */
export const SETTINGS_INDEX: { section: SectionId; title: string; terms?: string }[] = [
  { section: 'playback', title: 'Audio', terms: 'audio language track' },
  { section: 'playback', title: 'Subtitles', terms: 'subtitle language track' },
  { section: 'playback', title: 'When to show subtitles', terms: 'forced always off' },
  { section: 'playback', title: 'Default quality', terms: 'bitrate resolution' },
  { section: 'playback', title: 'Autoplay next episode', terms: 'credits countdown' },
  { section: 'playback', title: 'Skip intros', terms: 'skip intro automatically opening titles' },
  { section: 'playback', title: 'Skip back', terms: 'seek rewind' },
  { section: 'playback', title: 'Skip forward', terms: 'seek' },
  { section: 'subtitles', title: 'Subtitle size', terms: 'font scale bigger smaller' },
  { section: 'subtitles', title: 'Subtitle font', terms: 'typeface' },
  { section: 'subtitles', title: 'Subtitle colour', terms: 'color yellow' },
  { section: 'subtitles', title: 'Subtitle background', terms: 'box' },
  { section: 'subtitles', title: 'Subtitle edge', terms: 'outline shadow' },
  { section: 'subtitles', title: 'Subtitle position', terms: 'top bottom height' },
  { section: 'subtitles', title: 'Styled ASS subtitles', terms: 'anime fansub' },
  { section: 'home', title: 'Home rows', terms: 'continue watching recently added watchlist playlists because you watched gems order reorder hide' },
  { section: 'home', title: 'Trending', terms: 'tmdb trending films series discover explore' },
  { section: 'home', title: 'Popular and top rated', terms: 'tmdb search popular top rated best discover explore' },
  { section: 'appearance', title: 'Theme', terms: 'dark light' },
  { section: 'friends', title: 'Show friends’ libraries', terms: 'joined separate' },
  { section: 'friends', title: 'Friends’ servers' },
  { section: 'account', title: 'Signed-in devices', terms: 'sessions sign out log out logout devices phone' },
  { section: 'experimental', title: 'Stream window', terms: 'discord share' },
  { section: 'overview', title: 'Now playing', terms: 'streams watching' },
  { section: 'overview', title: 'Jobs', terms: 'queue thumbnails' },
  { section: 'overview', title: 'Cache', terms: 'disk space' },
  { section: 'overview', title: 'Hardware', terms: 'gpu nvenc benchmark' },
  { section: 'backups', title: 'Scheduled backups', terms: 'backup export schedule daily weekly keep folder' },
  { section: 'backups', title: 'Restore a backup', terms: 'restore import undo' },
  { section: 'backups', title: 'Optimise the database', terms: 'vacuum optimize optimise upkeep maintenance database sqlite' },
  { section: 'usage', title: 'Usage', terms: 'cpu memory ram network bandwidth gpu load performance charts resources' },
  { section: 'libraries', title: 'Libraries', terms: 'folders add scan' },
  { section: 'overview', title: 'Updates', terms: 'update upgrade new version install automatically check' },
  { section: 'libraries', title: 'Import watch history', terms: 'plex jellyfin emby kodi file csv json watched' },
  { section: 'libraries', title: 'Nightly scan time', terms: 'schedule' },
  { section: 'libraries', title: 'Watch folders for changes', terms: 'new files' },
  { section: 'libraries', title: 'Mark watched at', terms: 'percent continue' },
  { section: 'libraries', title: 'Language', terms: 'metadata tmdb' },
  { section: 'libraries', title: 'Region', terms: 'certification rating' },
  { section: 'libraries', title: 'TMDB API key', terms: 'metadata' },
  { section: 'libraries', title: 'Anime from AniList', terms: 'anime anilist episode numbering absolute cour japanese' },
  { section: 'libraries', title: 'Data folder', terms: 'database storage' },
  { section: 'libraries', title: 'Cache folder', terms: 'move storage' },
  { section: 'libraries', title: 'Cache limit', terms: 'size gb' },
  { section: 'users', title: 'People', terms: 'users accounts add user password' },
  { section: 'sharing', title: 'How friends reach this server', terms: 'tailscale router port' },
  { section: 'sharing', title: 'Invite a friend', terms: 'share libraries' },
  { section: 'sharing', title: 'Servers you can watch', terms: 'link invite' },
  { section: 'attention', title: 'To fix', terms: 'needs attention unmatched fix match missing file' },
  { section: 'downloads', title: 'Downloads', terms: 'torrents' },
  { section: 'downloads', title: 'Search with', terms: 'prowlarr jackett indexer' },
  { section: 'downloads', title: 'Torrent client', terms: 'qbittorrent transmission' },
  { section: 'downloads', title: 'Download with', terms: 'qbittorrent transmission deluge client' },
  { section: 'downloads', title: 'Web UI address', terms: 'qbittorrent url' },
  { section: 'downloads', title: 'Rename and move into the library', terms: 'organize' },
  { section: 'downloads', title: 'Path mapping', terms: 'docker' },
  { section: 'transcoding', title: 'Hardware acceleration', terms: 'gpu nvenc' },
  { section: 'transcoding', title: 'Encoder preset', terms: 'quality speed' },
  { section: 'transcoding', title: 'Tone mapping', terms: 'hdr' },
  { section: 'transcoding', title: 'Max simultaneous transcodes', terms: 'streams' },
  { section: 'transcoding', title: 'Default remote quality', terms: 'bitrate' },
  { section: 'transcoding', title: 'Trickplay thumbnails', terms: 'seek bar preview' },
  { section: 'transcoding', title: 'Find TV intros', terms: 'skip intro' },
  { section: 'transcoding', title: 'Find intros and credits by', terms: 'sound audio picture video fingerprint' },
  { section: 'transcoding', title: 'Check subtitle timing', terms: 'subtitles out of sync drift delay' },
  { section: 'transcoding', title: 'Check files', terms: 'damaged corrupt broken files black zero holes integrity' },
  { section: 'intros', title: 'Intros & credits', terms: 'skip intro credits opening title sequence theme' },
  { section: 'transcoding', title: 'Background jobs at once', terms: 'concurrency' },
  { section: 'opensubtitles', title: 'API key', terms: 'opensubtitles account' },
  { section: 'opensubtitles', title: 'Languages', terms: 'subtitle languages fetch download' },
  { section: 'opensubtitles', title: 'Download for new files', terms: 'subtitles automatic' },
  { section: 'opensubtitles', title: 'Missing subtitles', terms: 'find download all' },
  { section: 'remote', title: 'Reach opex from anywhere', terms: 'tailscale remote https private address' },
  { section: 'remote', title: 'Trust Tailscale identity headers', terms: 'sign in passwordless' },
  { section: 'logs', title: 'Server log', terms: 'logs errors debug' },
];
