import type { ItemSummary } from '@opex/shared';

/** A complete ItemSummary with sensible defaults for tests. */
export function makeItem(over: Partial<ItemSummary> = {}): ItemSummary {
  return {
    id: 1,
    kind: 'movie',
    libraryId: 1,
    title: 'Arrival',
    year: 2016,
    sortTitle: 'Arrival',
    poster: null,
    backdrop: null,
    still: null,
    logo: null,
    runtimeMin: 116,
    rating: null,
    certification: null,
    genres: [],
    overview: null,
    addedAt: '2024-01-01T00:00:00Z',
    isNew: false,
    inWatchlist: false,
    state: null,
    unwatchedCount: null,
    episodeCount: null,
    showId: null,
    showTitle: null,
    seasonNumber: null,
    episodeNumber: null,
    episodeEnd: null,
    airDate: null,
    resolution: null,
    hdr: null,
    ...over,
  };
}
