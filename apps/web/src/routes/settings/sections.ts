/** The sections of Settings: your own first, then (for admins) the server's. */
export const USER_SECTIONS = [
  { id: 'playback', label: 'Playback', description: 'Languages, quality and what happens while you watch.' },
  { id: 'subtitles', label: 'Subtitles', description: 'How subtitles look, on every device you watch on.' },
  { id: 'appearance', label: 'Appearance', description: 'How opex looks.' },
  { id: 'friends', label: 'Friends', description: 'Friends’ servers you can watch, and how their libraries show.' },
  { id: 'experimental', label: 'Experimental', description: 'Features that are still being worked on.' },
] as const;

export const SERVER_SECTIONS = [
  { id: 'overview', label: 'Overview', description: 'What the server is doing right now.' },
  { id: 'libraries', label: 'Libraries', description: 'The folders opex scans for films and TV.' },
  { id: 'users', label: 'Users', description: 'Who can sign in, and which libraries each person sees.' },
  { id: 'sharing', label: 'Friends & sharing', description: 'Friends’ servers you watch, and who can watch yours.' },
  { id: 'attention', label: 'Needs attention', description: 'Files opex couldn’t match or read.' },
  { id: 'downloads', label: 'Downloads', description: 'Release search, the torrent client and where downloads go.' },
  { id: 'transcoding', label: 'Transcoding', description: 'Converting video for devices that can’t play a file as it is.' },
  { id: 'metadata', label: 'Library & metadata', description: 'Scanning, when something counts as watched, and TMDB.' },
  { id: 'opensubtitles', label: 'OpenSubtitles', description: 'Downloading subtitles your files don’t have.' },
  { id: 'remote', label: 'Remote access & security', description: 'Reaching opex away from home, and signing in.' },
  { id: 'storage', label: 'Storage & logs', description: 'Where opex keeps its data, and what the server has been doing.' },
] as const;

export type UserSectionId = (typeof USER_SECTIONS)[number]['id'];
export type ServerSectionId = (typeof SERVER_SECTIONS)[number]['id'];
export type SectionId = UserSectionId | ServerSectionId;

export const SECTION_IDS: readonly SectionId[] = [...USER_SECTIONS, ...SERVER_SECTIONS].map((s) => s.id);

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
  logs: 'storage',
};
