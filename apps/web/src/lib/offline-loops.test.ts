import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OfflineJob } from '@opex/shared';

const K = (c: string) => c.repeat(20);
const entry = (key: string, over: object = {}) => ({
  key, itemId: key.charCodeAt(0), quality: 'original', device: { hevc: true }, item: { id: 1, kind: 'movie', title: key }, state: 'preparing',
  prepared: 0, size: null, received: 0, durationS: 60, subtitles: [], poster: false, positionS: 0, unsent: null, addedAt: 0, error: null, ...over,
});
const job = (key: string, over: Partial<OfflineJob> = {}) => ({ key, state: 'preparing', progress: 0, size: null, durationS: 60, subtitles: [], madeAs: 'original', error: null, ...over }) as OfflineJob;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('downloads waiting for the server', () => {
  let jobs: OfflineJob[];
  let posts: { itemId: number; quality: string; device?: unknown }[];
  let asked: string[];
  let made: (itemId: number) => OfflineJob;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    localStorage.clear();
    jobs = [];
    posts = [];
    asked = [];
    vi.stubGlobal('caches', { open: async () => ({ put: async () => undefined, keys: async () => [], delete: async () => true }) });
    Object.defineProperty(navigator, 'serviceWorker', { value: {}, configurable: true });
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input), 'http://localhost');
      if (url.pathname.endsWith('/file.mp4')) return new Promise(() => undefined); // a slow download, never done
      if (url.pathname === '/api/offline' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as (typeof posts)[number];
        posts.push(body);
        return json(made(body.itemId));
      }
      if (url.pathname === '/api/offline') {
        const keys = url.searchParams.get('keys')!.split(',');
        asked.push(keys.join());
        return json(jobs.filter((j) => keys.includes(j.key)));
      }
      return json({});
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const load = async (list: object[]) => {
    localStorage.setItem('opex.offline.v1', JSON.stringify(list));
    const offline = await import('./offline');
    offline.kick();
    await vi.advanceTimersByTimeAsync(50);
    return offline;
  };

  it('keep their percentages moving while another title downloads', async () => {
    jobs = [job(K('b'), { progress: 0.1 }), job(K('c'))];
    const offline = await load([entry(K('a'), { state: 'downloading', prepared: 1, size: 10_000_000 }), entry(K('b')), entry(K('c'))]);
    expect(offline.offlineEntry(K('b'))!.prepared).toBe(0.1);
    jobs = [job(K('b'), { progress: 0.6 }), job(K('c'), { progress: 0.2 })];
    await vi.advanceTimersByTimeAsync(2_100);
    expect(offline.offlineEntry(K('a'))).toMatchObject({ state: 'downloading', received: 0 });
    expect([K('b'), K('c')].map((k) => offline.offlineEntry(k)!.prepared)).toEqual([0.6, 0.2]);
    // One request for all of them.
    expect(asked.every((k) => k === `${K('b')},${K('c')}`)).toBe(true);
  });

  it('a ready one is fetched though an earlier one is still being made', async () => {
    jobs = [job(K('a'), { progress: 0.3 }), job(K('b'), { state: 'ready', progress: 1, size: 5_000_000, subtitles: [{ streamId: 3, label: 'English', language: 'eng', forced: false, url: '' }] })];
    const offline = await load([entry(K('a')), entry(K('b'))]);
    expect(offline.offlineEntry(K('b'))).toMatchObject({ state: 'downloading', size: 5_000_000, subtitles: [{ streamId: 3 }] });
    expect(offline.offlineEntry(K('a'))!.state).toBe('preparing');
  });

  it('asks again when the server has forgotten one, and starts over if the copy is another', async () => {
    made = () => job(K('d'), { progress: 0 });
    const offline = await load([entry(K('a'), { received: 8_388_608 })]);
    expect(posts).toEqual([{ itemId: 97, quality: 'original', device: { hevc: true } }]);
    expect(offline.offlineEntry(K('a'))).toBeNull();
    expect(offline.offlineEntry(K('d'))).toMatchObject({ received: 0, state: 'preparing' });
  });

  it('leaves a paused one alone', async () => {
    jobs = [job(K('a'), { progress: 0.3 })];
    const offline = await load([entry(K('a'))]);
    offline.pauseOffline(K('a'));
    jobs = [job(K('a'), { state: 'ready', size: 5 })];
    await vi.advanceTimersByTimeAsync(5_000);
    expect(offline.offlineEntry(K('a'))).toMatchObject({ state: 'paused', prepared: 0.3 });
  });
});
