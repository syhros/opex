import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFS, HOME_ROW_IDS, homeLayout, userPrefsSchema } from './prefs';

describe('homeLayout', () => {
  it('is every row, on, in the default order when nothing is saved', () => {
    expect(homeLayout(undefined)).toEqual(HOME_ROW_IDS.map((id) => ({ id, on: true })));
    expect(homeLayout(DEFAULT_PREFS.homeRows)).toEqual(homeLayout([]));
  });

  it('keeps the saved order and switches, dropping unknown and repeated rows', () => {
    const saved = [
      { id: 'gems', on: true },
      { id: 'nonsense', on: true },
      { id: 'continue', on: false },
      { id: 'gems', on: false },
    ];
    const out = homeLayout(saved);
    expect(out.slice(0, 2)).toEqual([
      { id: 'gems', on: true },
      { id: 'continue', on: false },
    ]);
    expect(out.map((r) => r.id).sort()).toEqual([...HOME_ROW_IDS].sort());
  });

  it('puts a row added in a later opex after the row it follows by default', () => {
    // Someone who saved their rows before Trending existed, with Watchlist moved first.
    const saved = ['watchlist', 'continue', 'recent-movies', 'recent-episodes', 'playlists', 'because', 'gems'].map((id) => ({ id, on: true }));
    expect(homeLayout(saved).map((r) => r.id)).toEqual([
      'watchlist',
      'continue',
      'recent-movies',
      'recent-episodes',
      'playlists',
      'because',
      'trending-movies',
      'trending-shows',
      'gems',
    ]);
  });
});

describe('userPrefsSchema', () => {
  it('turns every Search list on by default and keeps rows it doesn’t know', () => {
    expect(DEFAULT_PREFS.searchLists).toEqual({ popular: true, topRated: true });
    expect(userPrefsSchema.parse({ homeRows: [{ id: 'mystery', on: true }] }).homeRows).toEqual([{ id: 'mystery', on: true }]);
  });
});
