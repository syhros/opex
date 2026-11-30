import { describe, expect, it } from 'vitest';
import type { ItemSummary } from '@opex/shared';
import type { OfflineEntry } from '@/lib/offline';
import { entryProgress, entryStatus } from './OfflineControls';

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
    expect(entryStatus({ ...fetching, state: 'paused' })).toBe('Paused · 25%');
    expect(entryProgress({ ...fetching, state: 'done' })).toBe(1);
    expect(entryStatus({ ...base, state: 'failed', error: 'The file is missing' })).toBe('The file is missing');
  });
});
