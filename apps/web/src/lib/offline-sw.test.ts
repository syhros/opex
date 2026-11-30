// @vitest-environment node
/**
 * public/offline-sw.js answers a saved film's byte ranges from the pieces in the cache. Run it
 * against a fake cache: a 10-byte "film" stored in 4-byte pieces.
 */
import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

const KEY = 'a'.repeat(20);
const FILM = Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
type Handler = (e: { request: Request; respondWith: (r: Promise<Response>) => void }) => void;
let onFetch: Handler;

function store(withChunk2 = true): Map<string, Uint8Array | string> {
  const m = new Map<string, Uint8Array | string>();
  m.set(`/offline-media/${KEY}/meta`, JSON.stringify({ size: 10, chunkSize: 4, type: 'video/mp4' }));
  m.set(`/offline-media/${KEY}/chunk/0`, FILM.slice(0, 4));
  m.set(`/offline-media/${KEY}/chunk/1`, FILM.slice(4, 8));
  if (withChunk2) m.set(`/offline-media/${KEY}/chunk/2`, FILM.slice(8));
  m.set(`/offline-media/${KEY}/poster.jpg`, 'poster');
  return m;
}
let saved = store();

beforeAll(() => {
  const src = fs.readFileSync(path.resolve(__dirname, '../../public/offline-sw.js'), 'utf8');
  const self = {
    location: { origin: 'https://opex.test' },
    addEventListener: (type: string, fn: Handler) => {
      if (type === 'fetch') onFetch = fn;
    },
  };
  const caches = {
    open: async () => ({
      match: async (p: string) => {
        const v = saved.get(p);
        return v === undefined ? undefined : new Response(v);
      },
    }),
  };
  new Function('self', 'caches', src)(self, caches);
});

async function get(p: string, range?: string): Promise<Response | null> {
  let answer: Promise<Response> | null = null;
  onFetch({ request: new Request(`https://opex.test${p}`, { headers: range ? { range } : {} }), respondWith: (r) => (answer = r) });
  return answer;
}
const bytes = async (r: Response) => Array.from(new Uint8Array(await r.arrayBuffer()));

describe('offline service worker', () => {
  it('answers a range across two pieces', async () => {
    const r = (await get(`/offline-media/${KEY}/video.mp4`, 'bytes=3-6'))!;
    expect(r.status).toBe(206);
    expect(r.headers.get('content-range')).toBe('bytes 3-6/10');
    expect(r.headers.get('content-type')).toBe('video/mp4');
    expect(await bytes(r)).toEqual([3, 4, 5, 6]);
  });

  it('answers an open range, a range past the end and a suffix range', async () => {
    const open = (await get(`/offline-media/${KEY}/video.mp4`, 'bytes=0-'))!;
    expect(open.headers.get('content-range')).toBe('bytes 0-9/10');
    expect(await bytes(open)).toEqual([...FILM]);
    const past = (await get(`/offline-media/${KEY}/video.mp4`, 'bytes=8-99'))!;
    expect(await bytes(past)).toEqual([8, 9]);
    const suffix = (await get(`/offline-media/${KEY}/video.mp4`, 'bytes=-3'))!;
    expect(suffix.headers.get('content-range')).toBe('bytes 7-9/10');
    expect(await bytes(suffix)).toEqual([7, 8, 9]);
  });

  it('refuses a range that starts past the end', async () => {
    const r = (await get(`/offline-media/${KEY}/video.mp4`, 'bytes=10-'))!;
    expect(r.status).toBe(416);
    expect(r.headers.get('content-range')).toBe('bytes */10');
  });

  it('says so when a piece is missing, and leaves other paths alone', async () => {
    saved = store(false);
    expect((await get(`/offline-media/${KEY}/video.mp4`, 'bytes=6-9'))!.status).toBe(404);
    saved = store();
    expect(await (await get(`/offline-media/${KEY}/poster.jpg`))!.text()).toBe('poster');
    expect((await get(`/offline-media/${KEY}/subs/1.vtt`))!.status).toBe(404);
    expect(await get('/api/items/1')).toBeNull();
  });
});
