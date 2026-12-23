import { describe, expect, it } from 'vitest';
import type { ItemSummary, OfflinePlan } from '@opex/shared';
import type { OfflineEntry } from '@/lib/offline';
import { entryProgress, entryStatus, originalChoice } from './OfflineControls';

const base: OfflineEntry = {
  key: 'b'.repeat(20),
  itemId: 1,
  quality: 'standard',
  item: { id: 1, title: 'A Film', kind: 'movie' } as ItemSummary,
  state: 'preparing',
  prepared: 0,
  size: null,
  received: 0,
  durationS: 600,
  subtitles: [],
  poster: false,
  positionS: 0,
  unsent: null,
  addedAt: 0,
  error: null,
};

describe('download progress', () => {
  it('follows the server making the copy, then this device fetching it', () => {
    expect(entryStatus(base)).toBe('Waiting for the server');
    expect(entryStatus({ ...base, prepared: 0.42 })).toBe('Getting it ready · 42%');
    const fetching = { ...base, state: 'downloading' as const, prepared: 1, size: 200 * 1024 * 1024, received: 50 * 1024 * 1024 };
    expect(entryProgress(fetching)).toBe(0.25);
    expect(entryStatus(fetching)).toMatch(/^Downloading · 25% of 200/);
    expect(entryStatus({ ...fetching, received: 0 })).toMatch(/^Waiting to download · 200/);
    expect(entryStatus({ ...fetching, state: 'paused' })).toBe('Paused · 25%');
    expect(entryProgress({ ...fetching, state: 'done' })).toBe(1);
    expect(entryStatus({ ...base, state: 'failed', error: 'The file is missing' })).toBe('The file is missing');
  });
});

describe('offering Original video', () => {
  const plan = (original: Partial<OfflinePlan['original']>): OfflinePlan => ({ itemId: 1, sizes: { original: 1, high: 1, standard: 1, saver: 1 }, original: { kept: true, convertsAudio: false, why: null, bitrate: 3_000_000, ...original } });
  const cant = plan({ kept: false, why: 'device' });
  const big = plan({ kept: false, why: 'size', bitrate: 78_400_000 });

  it('isn’t offered when this device can’t play the title', () => {
    expect(originalChoice([])).toBeNull();
    expect(originalChoice([cant])).toBeNull();
    expect(originalChoice([cant, cant])).toBeNull();
  });

  it('says what happens to one title', () => {
    expect(originalChoice([plan({})])!.note).toMatch(/^As it is/);
    expect(originalChoice([plan({ convertsAudio: true })])!.note).toMatch(/sound converted/);
    expect(originalChoice([big])).toEqual({ note: 'Too big to keep as it is (78 Mbps): it will be converted to 1080p, like High.', warn: true });
    expect(originalChoice([plan({ kept: false, why: 'format' })])!.warn).toBe(true);
  });

  it('counts the episodes of a season that will be converted', () => {
    expect(originalChoice([plan({}), plan({})])).toMatchObject({ warn: false });
    expect(originalChoice([plan({}), plan({}), big])!.note).toBe('2 of 3 as they are. 1 will be converted to 1080p (too big to keep).');
    expect(originalChoice([plan({}), cant])!.note).toBe('1 of 2 as they are. 1 will be converted to 1080p (this device can’t play them as they are).');
    expect(originalChoice([big, big])!.note).toBe('All 2 will be converted to 1080p (too big to keep).');
  });
});
