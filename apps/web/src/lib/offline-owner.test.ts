import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('offline copies belong to one account', () => {
  const deleted: string[] = [];
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    deleted.length = 0;
    vi.stubGlobal('caches', { delete: async (name: string) => (deleted.push(name), true) });
    localStorage.setItem('opex.offline.v1', JSON.stringify([{ key: 'k1', itemId: 7, state: 'done', subtitles: [] }]));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('keeps them for whoever saved them, and deletes them when someone else signs in', async () => {
    const offline = await import('./offline');
    // Saved before owners were recorded: the first account to sign in adopts them.
    await offline.claimOfflineFor(1);
    expect(offline.offlineEntry('k1')).not.toBeNull();
    await offline.claimOfflineFor(1);
    expect(offline.offlineEntry('k1')).not.toBeNull();
    expect(deleted).toEqual([]);

    await offline.claimOfflineFor(2);
    expect(offline.offlineEntry('k1')).toBeNull();
    expect(deleted).toEqual(['opex-offline']);
    expect(JSON.parse(localStorage.getItem('opex.offline.v1')!)).toEqual([]);
  });
});
