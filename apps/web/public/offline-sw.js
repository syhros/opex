/*
 * Offline films, inside the service worker (loaded with importScripts before Workbox's routes).
 *
 * A saved film lives in the "opex-offline" cache as pieces (/offline-media/<key>/chunk/<n>)
 * plus a small description (/offline-media/<key>/meta: size, piece size, type). The player asks
 * for /offline-media/<key>/video.mp4 with byte ranges, and this answers each range from the
 * pieces, so nothing needs the network. Posters and subtitles are stored whole under the same
 * prefix and answered as they are.
 */
/* global self, caches */
const OFFLINE_CACHE = 'opex-offline';
const PREFIX = '/offline-media/';
/** The most one answer carries; the player asks again for the rest. */
const MAX_ANSWER = 4 * 1024 * 1024;

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(PREFIX)) return;
  event.respondWith(answer(url.pathname, event.request));
});

async function answer(pathname, request) {
  const cache = await caches.open(OFFLINE_CACHE);
  const m = /^\/offline-media\/([a-f0-9]{20})\/video\.mp4$/.exec(pathname);
  if (!m) return (await cache.match(pathname)) ?? new Response('Not saved on this device', { status: 404 });

  const metaRes = await cache.match(`${PREFIX}${m[1]}/meta`);
  if (!metaRes) return new Response('Not saved on this device', { status: 404 });
  const meta = await metaRes.json();
  const size = meta.size;

  let start = 0;
  let end = size - 1;
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') ?? '');
  if (range) {
    if (range[1] === '' && range[2] !== '') {
      start = Math.max(0, size - Number(range[2]));
    } else {
      start = Number(range[1] || 0);
      if (range[2] !== '') end = Math.min(size - 1, Number(range[2]));
    }
  }
  if (start >= size || start > end) {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  }
  end = Math.min(end, start + MAX_ANSWER - 1);

  const parts = [];
  for (let n = Math.floor(start / meta.chunkSize); n * meta.chunkSize <= end; n++) {
    const piece = await cache.match(`${PREFIX}${m[1]}/chunk/${n}`);
    if (!piece) return new Response('Part of this film is still downloading', { status: 404 });
    const buf = await piece.arrayBuffer();
    const from = Math.max(0, start - n * meta.chunkSize);
    const to = Math.min(buf.byteLength, end - n * meta.chunkSize + 1);
    parts.push(buf.slice(from, to));
  }
  const body = new Blob(parts, { type: meta.type || 'video/mp4' });
  return new Response(body, {
    status: 206,
    headers: {
      'Content-Type': meta.type || 'video/mp4',
      'Content-Length': String(body.size),
      'Content-Range': `bytes ${start}-${start + body.size - 1}/${size}`,
      'Accept-Ranges': 'bytes',
    },
  });
}
