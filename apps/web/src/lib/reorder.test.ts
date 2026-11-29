import { describe, expect, it } from 'vitest';
import type { PlaylistDetail, PlaylistEntryDto } from '@opex/shared';
import { makeItem } from '@/test/fixtures';
import { applyEntryOrder, entryFirstItemId, entryQueueLength, moveId, queueIndexForEntry, seededShuffle, shiftId } from './reorder';

const entry = (id: number, over: Partial<PlaylistEntryDto> = {}): PlaylistEntryDto => ({
  id,
  position: id,
  collapsed: false,
  item: makeItem({ id: id * 100 }),
  episodes: [],
  runtimeS: 0,
  remainingS: 0,
  ...over,
});

const detail = (entries: PlaylistEntryDto[]): PlaylistDetail => ({
  id: 1,
  name: 'Mix',
  description: null,
  itemCount: entries.length,
  watchedCount: 0,
  totalRuntimeS: 0,
  remainingS: 0,
  cover: { custom: null, mosaic: [] },
  logo: null,
  next: null,
  hero: null,
  heroLogo: null,
  updatedAt: '',
  entries,
  resume: null,
  progress: {},
});

describe('moveId / shiftId', () => {
  it('moves down and up', () => {
    expect(moveId([1, 2, 3, 4], 1, 3)).toEqual([2, 3, 1, 4]);
    expect(moveId([1, 2, 3, 4], 4, 2)).toEqual([1, 4, 2, 3]);
  });
  it('returns the input for no-ops and unknown ids', () => {
    const ids = [1, 2, 3];
    expect(moveId(ids, 2, 2)).toBe(ids);
    expect(moveId(ids, 9, 2)).toBe(ids);
  });
  it('shifts with clamping', () => {
    expect(shiftId([1, 2, 3], 1, 1)).toEqual([2, 1, 3]);
    expect(shiftId([1, 2, 3], 3, 5)).toEqual([1, 2, 3]);
    expect(shiftId([1, 2, 3], 3, -2)).toEqual([3, 1, 2]);
  });
});

describe('applyEntryOrder', () => {
  it('reorders entries and renumbers positions', () => {
    const d = detail([entry(1), entry(2), entry(3)]);
    const out = applyEntryOrder(d, [3, 1, 2]);
    expect(out.entries.map((e) => e.id)).toEqual([3, 1, 2]);
    expect(out.entries.map((e) => e.position)).toEqual([0, 1, 2]);
    expect(d.entries.map((e) => e.id)).toEqual([1, 2, 3]); // immutable
  });
  it('keeps unmentioned entries at the end and ignores unknown ids', () => {
    const out = applyEntryOrder(detail([entry(1), entry(2), entry(3)]), [2, 99]);
    expect(out.entries.map((e) => e.id)).toEqual([2, 1, 3]);
  });
});

describe('queue maths', () => {
  const season = entry(2, {
    item: makeItem({ id: 200, kind: 'season' }),
    episodes: [makeItem({ id: 201, kind: 'episode' }), makeItem({ id: 202, kind: 'episode' }), makeItem({ id: 203, kind: 'episode' })],
  });
  const entries = [entry(1), season, entry(3, { item: makeItem({ id: 300, kind: 'episode' }) })];

  it('expands seasons/shows into their episodes', () => {
    expect(entryQueueLength(entries[0]!)).toBe(1);
    expect(entryQueueLength(season)).toBe(3);
    expect(queueIndexForEntry(entries, 0)).toBe(0);
    expect(queueIndexForEntry(entries, 1)).toBe(1);
    expect(queueIndexForEntry(entries, 2)).toBe(4);
  });
  it('first playable item of an entry', () => {
    expect(entryFirstItemId(entries[0]!)).toBe(100);
    expect(entryFirstItemId(season)).toBe(201);
  });
  it('seeded shuffle is deterministic and a permutation', () => {
    const a = seededShuffle([1, 2, 3, 4, 5, 6, 7, 8], 42);
    expect(seededShuffle([1, 2, 3, 4, 5, 6, 7, 8], 42)).toEqual(a);
    expect([...a].sort()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(seededShuffle([1, 2, 3, 4, 5, 6, 7, 8], 7)).not.toEqual(a);
  });
});
