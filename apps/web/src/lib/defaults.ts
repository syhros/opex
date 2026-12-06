/**
 * Default user prefs. Mirrors DEFAULT_PREFS from @opex/shared (parity is unit-tested) so the
 * entry chunk doesn't pull zod in just for defaults.
 */
import type { UserPrefs } from '@opex/shared';

export const DEFAULT_PREFS: UserPrefs = {
  audioLanguage: 'eng',
  subtitleLanguage: 'eng',
  subtitleMode: 'forced',
  quality: 'auto',
  autoplayNext: true,
  skipIntro: 'button',
  subtitleStyle: { size: 'medium', background: 0.5, position: 'bottom', font: 'sans', color: 'white', edge: 'auto', bold: false },
  styledSubtitles: true,
  theme: 'dark',
  skipBackS: 10,
  skipForwardS: 30,
  streamWindow: false,
  joinedLibraries: false,
  homeRows: ['continue', 'recent-movies', 'recent-episodes', 'watchlist', 'playlists', 'because', 'trending-movies', 'trending-shows', 'gems'].map((id) => ({
    id,
    on: true,
  })),
  searchLists: { popular: true, topRated: true },
};
