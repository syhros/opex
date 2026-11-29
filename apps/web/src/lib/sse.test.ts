import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DownloadInfo, HomeResponse, ItemDetail, ItemSummary, Library, ScanStatus } from '@opex/shared';
import { makeItem } from '@/test/fixtures';
import { patchItemsDeep } from './cachePatch';
import { qk } from './queryKeys';
import { applyServerEvent } from './sse';

function client() {
  return new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
}

const ep = (id: number, over: Partial<ItemSummary> = {}) => makeItem({ id, kind: 'episode', title: `Ep ${id}`, ...over });

describe('patchItemsDeep', () => {
  it('patches matching items anywhere and keeps untouched references', () => {
    const untouched = { items: [ep(2)] };
    const data = { a: { rows: [{ items: [ep(1), ep(3)] }] }, b: untouched };
    const out = patchItemsDeep(data, new Set([1]), (i) => ({ ...i, inWatchlist: true }));
    expect(out).not.toBe(data);
    expect(out.a.rows[0]!.items[0]!.inWatchlist).toBe(true);
    expect(out.a.rows[0]!.items[1]).toBe(data.a.rows[0]!.items[1]);
    expect(out.b).toBe(untouched);
  });

  it('returns the same reference when nothing matches', () => {
    const data = [ep(1), ep(2)];
    expect(patchItemsDeep(data, new Set([9]), (i) => ({ ...i, title: 'x' }))).toBe(data);
  });
});

describe('applyServerEvent', () => {
  let qc: QueryClient;
  beforeEach(() => {
    qc = client();
  });

  const home = (items: ItemSummary[]): HomeResponse => ({
    hero: [],
    rows: [{ id: 'continue', kind: 'continue', title: 'Continue Watching', layout: 'landscape', items }],
  });

  it('progress patches item state everywhere (continue row, detail, episode lists)', () => {
    qc.setQueryData(qk.home, home([ep(1)]));
    qc.setQueryData(qk.continue, [ep(1)]);
    qc.setQueryData(qk.item(1), { ...ep(1), cast: [] } as unknown as ItemDetail);
    qc.setQueryData(qk.episodes(10, 1), [ep(1), ep(2)]);
    const spy = vi.spyOn(qc, 'invalidateQueries');

    applyServerEvent(qc, { type: 'progress', itemId: 1, positionS: 600, durationS: 2400, watched: false, state: 'playing', deviceId: 'other' }, 'me');

    expect(qc.getQueryData<HomeResponse>(qk.home)!.rows[0]!.items[0]!.state).toMatchObject({ positionS: 600, durationS: 2400, progress: 0.25 });
    expect(qc.getQueryData<ItemSummary[]>(qk.continue)![0]!.state!.progress).toBe(0.25);
    expect(qc.getQueryData<ItemDetail>(qk.item(1))!.state!.positionS).toBe(600);
    expect(qc.getQueryData<ItemSummary[]>(qk.episodes(10, 1))![1]!.state).toBeNull();
    // Already in the row and still playing: no refetch needed.
    expect(spy).not.toHaveBeenCalled();
  });

  it('ignores the echo of our own device', () => {
    qc.setQueryData(qk.continue, [ep(1)]);
    applyServerEvent(qc, { type: 'progress', itemId: 1, positionS: 600, durationS: 2400, watched: false, state: 'playing', deviceId: 'me' }, 'me');
    expect(qc.getQueryData<ItemSummary[]>(qk.continue)![0]!.state).toBeNull();
  });

  it('refetches Continue Watching when a new item starts elsewhere or playback pauses', () => {
    qc.setQueryData(qk.continue, [ep(1)]);
    const spy = vi.spyOn(qc, 'invalidateQueries');
    applyServerEvent(qc, { type: 'progress', itemId: 5, positionS: 10, durationS: 100, watched: false, state: 'playing', deviceId: null }, 'me');
    expect(spy).toHaveBeenCalledWith({ queryKey: qk.continue });
    spy.mockClear();
    applyServerEvent(qc, { type: 'progress', itemId: 1, positionS: 10, durationS: 100, watched: false, state: 'paused', deviceId: null }, 'me');
    expect(spy).toHaveBeenCalledWith({ queryKey: qk.home });
  });

  it('watched marks items and invalidates dependants', () => {
    qc.setQueryData(qk.episodes(10, 1), [ep(1, { state: { positionS: 50, durationS: 100, progress: 0.5, watched: false, lastPlayedAt: null } }), ep(2)]);
    const spy = vi.spyOn(qc, 'invalidateQueries');
    applyServerEvent(qc, { type: 'watched', itemIds: [1, 2], watched: true }, 'me');
    const eps = qc.getQueryData<ItemSummary[]>(qk.episodes(10, 1))!;
    expect(eps.map((e) => e.state?.watched)).toEqual([true, true]);
    expect(eps[0]!.state!.progress).toBe(0);
    expect(spy).toHaveBeenCalledWith({ queryKey: ['item'] });
  });

  it('watchlist-changed flips inWatchlist on every copy', () => {
    qc.setQueryData(qk.home, home([makeItem({ id: 7 })]));
    qc.setQueryData(qk.search('arr', 'all'), { query: 'arr', films: [makeItem({ id: 7 })], shows: [], episodes: [], people: [], counts: { films: 1, shows: 0, episodes: 0, people: 0 } });
    applyServerEvent(qc, { type: 'watchlist-changed', itemId: 7, inWatchlist: true }, 'me');
    expect(qc.getQueryData<HomeResponse>(qk.home)!.rows[0]!.items[0]!.inWatchlist).toBe(true);
    expect(qc.getQueryData<{ films: ItemSummary[] }>(qk.search('arr', 'all'))!.films[0]!.inWatchlist).toBe(true);
  });

  it('scan events update the live scan map and the libraries list', () => {
    const lib: Library = { id: 3, name: 'Films', type: 'movies', paths: ['/m'], itemCount: 0, lastScannedAt: null, scan: null };
    qc.setQueryData(qk.libraries, [lib]);
    const status: ScanStatus = { libraryId: 3, state: 'scanning', mode: 'full', progress: 0.4, filesSeen: 40, filesTotal: 100, message: null, startedAt: null };
    applyServerEvent(qc, { type: 'scan', status }, 'me');
    expect(qc.getQueryData<Record<number, ScanStatus>>(qk.scans)![3]).toEqual(status);
    expect(qc.getQueryData<Library[]>(qk.libraries)![0]!.scan).toEqual(status);
  });

  it('continue/playlist/library/item events invalidate the right keys', () => {
    const spy = vi.spyOn(qc, 'invalidateQueries');
    applyServerEvent(qc, { type: 'continue-changed' }, 'me');
    expect(spy).toHaveBeenCalledWith({ queryKey: qk.continue });
    applyServerEvent(qc, { type: 'playlist-changed', playlistId: 4 }, 'me');
    expect(spy).toHaveBeenCalledWith({ queryKey: qk.playlist(4) });
    expect(spy).toHaveBeenCalledWith({ queryKey: qk.playlistQueue(4) });
    applyServerEvent(qc, { type: 'library-changed', libraryId: 2 }, 'me');
    expect(spy).toHaveBeenCalledWith({ queryKey: qk.libraryItemsAll(2) });
    applyServerEvent(qc, { type: 'item-changed', itemId: 9 }, 'me');
    expect(spy).toHaveBeenCalledWith({ queryKey: qk.item(9) });
  });
});

describe('applyServerEvent: downloads', () => {
  const dl = (over: Partial<DownloadInfo> = {}): DownloadInfo => ({
    id: 1,
    kind: 'movie',
    tmdbId: 5,
    title: 'Orbit',
    year: 2022,
    season: null,
    episode: null,
    releaseTitle: 'Orbit.2022.1080p',
    indexer: 'One',
    size: 100,
    state: 'downloading',
    progress: 0.2,
    downloadBps: 10,
    uploadBps: 0,
    etaS: 8,
    seeds: 1,
    peers: 0,
    itemId: null,
    targetPath: null,
    files: [],
    error: null,
    addedAt: '2026-11-26T10:00:00.000Z',
    completedAt: null,
    ...over,
  });

  it('patches the downloads list in place and drops removed ones', () => {
    const qc = new QueryClient();
    qc.setQueryData(qk.downloads, [dl(), dl({ id: 2, addedAt: '2026-11-26T09:00:00.000Z' })]);
    applyServerEvent(qc, { type: 'download', download: dl({ progress: 0.5 }) }, null);
    expect(qc.getQueryData<DownloadInfo[]>(qk.downloads)!.map((d) => [d.id, d.progress])).toEqual([
      [1, 0.5],
      [2, 0.2],
    ]);
    applyServerEvent(qc, { type: 'download-removed', id: 2 }, null);
    expect(qc.getQueryData<DownloadInfo[]>(qk.downloads)!.map((d) => d.id)).toEqual([1]);
  });

  it('refreshes the title page when a file reaches the library', () => {
    const qc = new QueryClient();
    qc.setQueryData(qk.downloads, [dl({ itemId: 9 })]);
    const spy = vi.spyOn(qc, 'invalidateQueries');
    applyServerEvent(qc, { type: 'download', download: dl({ itemId: 9, progress: 0.3 }) }, null);
    expect(spy).not.toHaveBeenCalledWith({ queryKey: qk.item(9) });
    const file = { path: 'x', size: 1, progress: 0.3, itemId: 9, season: null, episode: null, etaS: 1, runtimeS: 60, canWatch: true, watchNote: null };
    applyServerEvent(qc, { type: 'download', download: dl({ itemId: 9, files: [file] }) }, null);
    expect(spy).toHaveBeenCalledWith({ queryKey: qk.item(9) });
  });
});
