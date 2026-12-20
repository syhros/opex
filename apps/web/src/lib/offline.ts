/**
 * Films and episodes saved to this device to watch without a connection.
 *
 * The server makes a phone-friendly MP4 (POST /api/offline); this fetches it in 4 MB pieces
 * into the "opex-offline" cache, where public/offline-sw.js plays it from. Pieces mean a
 * download that iOS pauses (the app left the screen, the phone locked) carries on from where it
 * stopped. The list of saved titles, with what each needs to show and play offline, is kept in
 * localStorage; progress made offline is sent to the server once it can be reached.
 */
import { useSyncExternalStore } from 'react';
import type { ItemSummary, OfflineJob, OfflineQuality } from '@opex/shared';
import { api, isApiError } from './api';
import { getDeviceId } from './device';
import { imageUrl } from './images';
import { formatBytes } from './format';

export const OFFLINE_CACHE = 'opex-offline';
const STORE_KEY = 'opex.offline.v1';
const QUALITY_KEY = 'opex.offline.quality';
const OWNER_KEY = 'opex.offline.owner';
export const CHUNK = 4 * 1024 * 1024;

export interface OfflineSubtitleEntry {
  streamId: number;
  label: string;
  language: string | null;
  forced: boolean;
}

export interface OfflineEntry {
  key: string;
  itemId: number;
  quality: OfflineQuality;
  /** What the list, the player and Media Session show (a snapshot from when it was saved). */
  item: ItemSummary;
  state: 'preparing' | 'downloading' | 'paused' | 'done' | 'failed';
  /** Server-side preparation, 0–1. */
  prepared: number;
  size: number | null;
  received: number;
  durationS: number;
  subtitles: OfflineSubtitleEntry[];
  poster: boolean;
  /** Where to carry on watching on this device. */
  positionS: number;
  /** Progress made while the server couldn't be reached, sent when it can. */
  unsent: { positionS: number; durationS: number; state: 'paused' | 'stopped' } | null;
  addedAt: number;
  error: string | null;
}

// ── store ────────────────────────────────────────────────────────────────
let entries: OfflineEntry[] = load();
const listeners = new Set<() => void>();

function load(): OfflineEntry[] {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    const list = raw ? (JSON.parse(raw) as OfflineEntry[]) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function commit(next: OfflineEntry[]): void {
  entries = next;
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(next));
  } catch {
    /* storage full: the in-memory list still works until the page closes */
  }
  listeners.forEach((l) => l());
}

function patch(key: string, change: Partial<OfflineEntry>): void {
  commit(entries.map((e) => (e.key === key ? { ...e, ...change } : e)));
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useOfflineEntries(): OfflineEntry[] {
  return useSyncExternalStore(subscribe, () => entries, () => entries);
}

/** The saved copy of an item, if any (any quality). */
export function useOfflineEntry(itemId: number | null | undefined): OfflineEntry | null {
  const list = useOfflineEntries();
  return itemId == null ? null : (list.find((e) => e.itemId === itemId) ?? null);
}

export function offlineEntry(key: string): OfflineEntry | null {
  return entries.find((e) => e.key === key) ?? null;
}

export function hasPlayableDownloads(): boolean {
  return entries.some((e) => e.state === 'done');
}

/** A download is running: a page reload would interrupt it. */
export function offlineBusy(): boolean {
  return running && entries.some((e) => e.state === 'preparing' || e.state === 'downloading');
}

/** This browser can keep and play downloads (not the desktop app, which has the server). */
export function offlineSupported(): boolean {
  return typeof window !== 'undefined' && 'caches' in window && 'serviceWorker' in navigator && !('opexNative' in window);
}

export function preferredQuality(): OfflineQuality {
  const q = typeof localStorage !== 'undefined' ? localStorage.getItem(QUALITY_KEY) : null;
  return q === 'high' || q === 'saver' || q === 'standard' ? q : 'standard';
}

export const mediaPath = (key: string) => `/offline-media/${key}`;
export const videoUrl = (key: string) => `${mediaPath(key)}/video.mp4`;
export const posterUrl = (key: string) => `${mediaPath(key)}/poster.jpg`;
export const subtitleUrl = (key: string, streamId: number) => `${mediaPath(key)}/subs/${streamId}.vtt`;

// ── actions ──────────────────────────────────────────────────────────────
/** Save items (a film, an episode, or a season's episodes) at a quality. */
export async function saveOffline(list: ItemSummary[], quality: OfflineQuality): Promise<void> {
  try {
    localStorage.setItem(QUALITY_KEY, quality);
  } catch {
    /* ignore */
  }
  // Ask the browser not to clear these when space runs low (iOS grants it to Home Screen apps).
  void navigator.storage?.persist?.().catch(() => false);
  for (const item of list) {
    if (entries.some((e) => e.itemId === item.id)) continue;
    const job = await api.post<OfflineJob>('/api/offline', { itemId: item.id, quality });
    const entry: OfflineEntry = {
      key: job.key,
      itemId: item.id,
      quality,
      item,
      state: job.state === 'ready' ? 'downloading' : 'preparing',
      prepared: job.progress,
      size: job.size,
      received: 0,
      durationS: job.durationS,
      subtitles: [],
      poster: false,
      positionS: item.state?.positionS ?? 0,
      unsent: null,
      addedAt: Date.now(),
      error: null,
    };
    commit([...entries.filter((e) => e.key !== job.key), entry]);
  }
  kick();
}

export function pauseOffline(key: string): void {
  const e = offlineEntry(key);
  if (e && (e.state === 'downloading' || e.state === 'preparing')) patch(key, { state: 'paused' });
  abortCurrent(key);
}

export function resumeOffline(key: string): void {
  const e = offlineEntry(key);
  if (!e || e.state === 'done') return;
  patch(key, { state: e.size != null && e.prepared >= 1 ? 'downloading' : 'preparing', error: null });
  kick();
}

/**
 * Saved titles belong to the account that saved them. When a different account signs in on
 * this device they are deleted rather than handed over: a child's account mustn't inherit
 * a parent's films. Signing out and back in as the same person keeps them. (Copies saved
 * before owners were recorded go to whoever signs in first.)
 */
export async function claimOfflineFor(userId: number): Promise<void> {
  const me = String(userId);
  let owner: string | null;
  try {
    owner = localStorage.getItem(OWNER_KEY);
    localStorage.setItem(OWNER_KEY, me);
  } catch {
    return;
  }
  if (owner === null || owner === me) return;
  for (const e of entries) abortCurrent(e.key);
  commit([]);
  try {
    if (typeof caches !== 'undefined') await caches.delete(OFFLINE_CACHE);
  } catch {
    /* nothing stored */
  }
}

export async function removeOffline(key: string): Promise<void> {
  abortCurrent(key);
  commit(entries.filter((e) => e.key !== key));
  await clearPieces(key);
  void api.del(`/api/offline/${key}`).catch(() => undefined);
}

async function clearPieces(key: string): Promise<void> {
  try {
    const cache = await caches.open(OFFLINE_CACHE);
    const prefix = mediaPath(key) + '/';
    for (const req of await cache.keys()) {
      if (new URL(req.url).pathname.startsWith(prefix)) await cache.delete(req);
    }
  } catch {
    /* nothing stored */
  }
}

/** Where to carry on, kept on this device; sent to the server now or when it can be reached. */
export function recordOfflineProgress(key: string, positionS: number, durationS: number, state: 'paused' | 'stopped'): void {
  const e = offlineEntry(key);
  if (!e) return;
  patch(key, { positionS, unsent: { positionS, durationS, state } });
  void flushProgress();
}

let flushing = false;
export async function flushProgress(): Promise<void> {
  if (flushing || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
  flushing = true;
  try {
    for (const e of entries.filter((x) => x.unsent)) {
      const u = e.unsent!;
      try {
        await api.post('/api/progress', { itemId: e.itemId, positionS: u.positionS, durationS: u.durationS, state: u.state, deviceId: getDeviceId() }, { silent401: true });
        const now = offlineEntry(e.key);
        if (now?.unsent === u) patch(e.key, { unsent: null });
      } catch (err) {
        // Signed out or the title is gone: keep the place on this device, stop retrying.
        if (isApiError(err) && err.status >= 400 && err.status < 500) patch(e.key, { unsent: null });
        else break;
      }
    }
  } finally {
    flushing = false;
  }
}

// ── the download loop (one title at a time) ──────────────────────────────
let running = false;
let controller: AbortController | null = null;
let currentKey: string | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

function abortCurrent(key: string): void {
  if (currentKey === key) controller?.abort();
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Start the loop if anything is waiting (safe to call any time). */
export function kick(): void {
  if (running || !offlineSupported()) return;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  running = true;
  void loop().finally(() => {
    running = false;
    listeners.forEach((l) => l());
  });
}

async function loop(): Promise<void> {
  for (;;) {
    const next = entries.find((e) => e.state === 'preparing' || e.state === 'downloading');
    if (!next) return;
    if (navigator.onLine === false) return; // the 'online' event starts it again
    currentKey = next.key;
    controller = new AbortController();
    try {
      if (next.state === 'preparing') await prepare(next, controller.signal);
      else await download(next, controller.signal);
    } catch (err) {
      if (controller.signal.aborted) continue; // paused or removed
      // The phone is full: trying again every few seconds would fetch the same piece for ever.
      if (isQuotaError(err)) {
        patch(next.key, { state: 'failed', error: notEnoughSpace(null) });
        continue;
      }
      const fatal = isApiError(err) && err.status >= 400 && err.status < 500 && err.status !== 404 && err.status !== 409;
      if (fatal) {
        patch(next.key, { state: 'failed', error: err instanceof Error ? err.message : 'Download failed' });
        continue;
      }
      // Lost the connection, or iOS paused the app: try again shortly.
      retryTimer = setTimeout(kick, 5_000);
      return;
    } finally {
      currentKey = null;
      controller = null;
    }
  }
}

async function prepare(e: OfflineEntry, signal: AbortSignal): Promise<void> {
  for (;;) {
    if (signal.aborted) throw new DOMException('aborted', 'AbortError');
    let job: OfflineJob;
    try {
      job = await api.get<OfflineJob>(`/api/offline/${e.key}`, { signal });
    } catch (err) {
      // The server restarted and forgot it: ask again (it finds the finished file if it's kept).
      if (!isApiError(err) || err.status !== 404) throw err;
      job = await api.post<OfflineJob>('/api/offline', { itemId: e.itemId, quality: e.quality }, { signal });
      if (job.key !== e.key) {
        await clearPieces(e.key);
        commit(entries.map((x) => (x.key === e.key ? { ...x, key: job.key, received: 0 } : x)));
        e = offlineEntry(job.key)!;
      }
    }
    if (job.state === 'failed') {
      patch(e.key, { state: 'failed', error: job.error ?? 'The server couldn’t make this copy' });
      return;
    }
    if (job.state === 'ready') {
      patch(e.key, {
        state: 'downloading',
        prepared: 1,
        size: job.size,
        durationS: job.durationS,
        subtitles: job.subtitles.map((s) => ({ streamId: s.streamId, label: s.label, language: s.language, forced: s.forced })),
      });
      return;
    }
    patch(e.key, { prepared: job.progress });
    await sleep(2_000);
  }
}

async function download(e: OfflineEntry, signal: AbortSignal): Promise<void> {
  const cache = await caches.open(OFFLINE_CACHE);
  const base = mediaPath(e.key);
  const size = e.size;
  if (size == null) {
    patch(e.key, { state: 'preparing' });
    return;
  }
  // A piece may have been stored before the count was saved: start from what's really there.
  let received = e.received - (e.received % CHUNK);
  // Not enough room for the rest: say so now, not after filling the phone to the brim.
  const est = await storageEstimate();
  const need = size - received + SPACE_MARGIN;
  if (est && est.quota - est.used < need) {
    patch(e.key, { state: 'failed', error: notEnoughSpace(need - (est.quota - est.used)) });
    return;
  }
  while (received < size) {
    const end = Math.min(size, received + CHUNK) - 1;
    const res = await fetch(`/api/offline/${e.key}/file.mp4`, { headers: { Range: `bytes=${received}-${end}` }, signal, credentials: 'same-origin' });
    if (res.status === 404 || res.status === 409) {
      // The server's copy expired: make it again (same key while the file is unchanged).
      patch(e.key, { state: 'preparing', prepared: 0 });
      return;
    }
    if (res.status !== 206) throw new Error(`Download failed (${res.status})`);
    const blob = await res.blob();
    if (blob.size !== end - received + 1) throw new Error('Incomplete piece');
    await cache.put(`${base}/chunk/${received / CHUNK}`, new Response(blob, { headers: { 'Content-Type': 'application/octet-stream' } }));
    received = end + 1;
    patch(e.key, { received });
  }

  // Subtitles and the poster, then the description that makes it playable.
  const saved: OfflineSubtitleEntry[] = [];
  for (const s of e.subtitles) {
    try {
      const r = await fetch(`/api/offline/${e.key}/subs/${s.streamId}.vtt`, { signal, credentials: 'same-origin' });
      if (!r.ok) continue;
      await cache.put(`${base}/subs/${s.streamId}.vtt`, new Response(await r.blob(), { headers: { 'Content-Type': 'text/vtt' } }));
      saved.push(s);
    } catch (err) {
      if (signal.aborted) throw err;
    }
  }
  let poster = false;
  const art = e.item.kind === 'episode' ? (e.item.still ?? e.item.poster) : e.item.poster;
  if (art) {
    try {
      const r = await fetch(imageUrl(art.id, e.item.kind === 'episode' ? 480 : 342, 'jpeg', null), { signal, credentials: 'same-origin' });
      if (r.ok) {
        await cache.put(`${base}/poster.jpg`, new Response(await r.blob(), { headers: { 'Content-Type': 'image/jpeg' } }));
        poster = true;
      }
    } catch (err) {
      if (signal.aborted) throw err;
    }
  }
  await cache.put(`${base}/meta`, new Response(JSON.stringify({ size, chunkSize: CHUNK, type: 'video/mp4' }), { headers: { 'Content-Type': 'application/json' } }));
  patch(e.key, { state: 'done', received: size, subtitles: saved, poster });
  // The phone has it now; the server's copy can go.
  void api.del(`/api/offline/${e.key}`).catch(() => undefined);
}

/** Room kept free beside a download (subtitles, the poster, the browser's own bookkeeping). */
const SPACE_MARGIN = 50 * 1024 * 1024;

export function isQuotaError(err: unknown): boolean {
  return err instanceof DOMException && (err.name === 'QuotaExceededError' || err.code === 22);
}

export function notEnoughSpace(short: number | null): string {
  return `Not enough space on this device${short ? `: ${formatBytes(short)} more is needed` : ''}. Free some space, then try again.`;
}

/** Space used and free for this site, if the browser says. */
export async function storageEstimate(): Promise<{ used: number; quota: number } | null> {
  try {
    const est = await navigator.storage?.estimate?.();
    return est && est.quota ? { used: est.usage ?? 0, quota: est.quota } : null;
  } catch {
    return null;
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    kick();
    void flushProgress();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') kick();
  });
  // Carry on with anything left from last time.
  if (entries.some((e) => e.state === 'preparing' || e.state === 'downloading')) setTimeout(kick, 3_000);
  setTimeout(() => void flushProgress(), 5_000);
}
