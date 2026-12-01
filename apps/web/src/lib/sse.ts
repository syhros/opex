/**
 * Server-Sent Events: one shared EventSource('/api/events') with reconnect + backoff, a tiny
 * subscriber registry, and `applyServerEvent`, the pure-ish cache reducer (unit-tested).
 */
import type { QueryClient } from '@tanstack/react-query';
import type { DashboardResponse, DownloadInfo, Library, PartyState, ScanStatus, ServerEvent, ServerEventType } from '@opex/shared';
import { itemInQueries, patchItemsInCache, progressPatch, watchedPatch, withState } from './cachePatch';
import { qk } from './queryKeys';

export const EVENT_TYPES: ServerEventType[] = [
  'progress',
  'watched',
  'continue-changed',
  'watchlist-changed',
  'playlist-changed',
  'scan',
  'library-changed',
  'item-changed',
  'job',
  'stream-ended',
  'download',
  'download-removed',
  'update',
  'party',
  'hello',
];

/** Patch / invalidate the query cache for one server event. */
export function applyServerEvent(qc: QueryClient, event: ServerEvent, ownDeviceId: string | null): void {
  switch (event.type) {
    case 'progress': {
      if (ownDeviceId && event.deviceId === ownDeviceId) return; // our own echo
      const inContinue = itemInQueries(qc, qk.continue, event.itemId) || itemInQueries(qc, qk.home, event.itemId);
      patchItemsInCache(qc, [event.itemId], (item) =>
        withState(item, progressPatch(event.positionS, event.durationS, event.watched)),
      );
      // A new item started elsewhere, or playback paused/stopped/finished: the row's membership/order may change.
      if (!inContinue || event.state !== 'playing' || event.watched) {
        void qc.invalidateQueries({ queryKey: qk.continue });
        void qc.invalidateQueries({ queryKey: qk.home });
      }
      return;
    }
    case 'watched': {
      patchItemsInCache(qc, event.itemIds, (item) => withState(item, watchedPatch(event.watched)));
      // Parents (unwatched counts), Continue Watching and next-up all depend on watched state.
      for (const key of [qk.continue, qk.home, ['item'], ['episodes'], ['library-items'], qk.watchlistAll, qk.playlists, ['playlist']]) {
        void qc.invalidateQueries({ queryKey: key });
      }
      return;
    }
    case 'continue-changed':
      void qc.invalidateQueries({ queryKey: qk.continue });
      void qc.invalidateQueries({ queryKey: qk.home });
      return;
    case 'watchlist-changed':
      patchItemsInCache(qc, [event.itemId], (item) =>
        item.inWatchlist === event.inWatchlist ? item : { ...item, inWatchlist: event.inWatchlist },
      );
      void qc.invalidateQueries({ queryKey: qk.watchlistAll });
      void qc.invalidateQueries({ queryKey: qk.home });
      return;
    case 'playlist-changed':
      void qc.invalidateQueries({ queryKey: qk.playlists });
      void qc.invalidateQueries({ queryKey: qk.playlist(event.playlistId) });
      void qc.invalidateQueries({ queryKey: qk.playlistQueue(event.playlistId) });
      void qc.invalidateQueries({ queryKey: qk.home });
      return;
    case 'scan': {
      const s = event.status;
      qc.setQueryData<Record<number, ScanStatus>>(qk.scans, (prev) => ({ ...(prev ?? {}), [s.libraryId]: s }));
      qc.setQueryData<Library[]>(qk.libraries, (prev) =>
        prev?.map((l) => (l.id === s.libraryId ? { ...l, scan: s } : l)),
      );
      qc.setQueryData<DashboardResponse>(qk.dashboard, (prev) => {
        if (!prev) return prev;
        const others = prev.scans.filter((x) => x.libraryId !== s.libraryId);
        return { ...prev, scans: [...others, s].sort((a, b) => a.libraryId - b.libraryId) };
      });
      if (s.state === 'idle') {
        void qc.invalidateQueries({ queryKey: qk.libraries });
        void qc.invalidateQueries({ queryKey: qk.home });
      }
      return;
    }
    case 'library-changed':
      void qc.invalidateQueries({ queryKey: qk.libraryItemsAll(event.libraryId) });
      void qc.invalidateQueries({ queryKey: qk.libraries });
      void qc.invalidateQueries({ queryKey: qk.home });
      return;
    case 'item-changed':
      void qc.invalidateQueries({ queryKey: qk.item(event.itemId) });
      void qc.invalidateQueries({ queryKey: ['episodes', event.itemId] });
      // A downloaded subtitle changes the subtitle overview of its film, season or show.
      void qc.invalidateQueries({ queryKey: ['item-subtitles'] });
      void qc.invalidateQueries({ queryKey: ['subtitle-search'] });
      void qc.invalidateQueries({ queryKey: ['subtitle-scan'] });
      return;
    case 'job':
    case 'stream-ended':
      void qc.invalidateQueries({ queryKey: qk.dashboard });
      return;
    case 'download': {
      const d = event.download;
      let prev: DownloadInfo | undefined;
      qc.setQueryData<DownloadInfo[]>(qk.downloads, (list) => {
        if (!list) return list;
        prev = list.find((x) => x.id === d.id);
        return [d, ...list.filter((x) => x.id !== d.id)].sort((a, b) => b.addedAt.localeCompare(a.addedAt));
      });
      if (!qc.getQueryData(qk.downloads)) void qc.invalidateQueries({ queryKey: qk.downloads });
      // A file just reached the library, or the download finished: pages showing it refresh.
      const fileIds = (x: DownloadInfo | undefined) => (x?.files ?? []).map((f) => f.itemId ?? 0).join(',');
      if (prev?.itemId !== d.itemId || fileIds(prev) !== fileIds(d) || (prev?.state !== d.state && d.state === 'completed')) {
        if (d.itemId) {
          void qc.invalidateQueries({ queryKey: qk.item(d.itemId) });
          void qc.invalidateQueries({ queryKey: ['episodes', d.itemId] });
        }
        void qc.invalidateQueries({ queryKey: qk.discoverAll });
        void qc.invalidateQueries({ queryKey: qk.wanted });
      }
      return;
    }
    case 'download-removed':
      qc.setQueryData<DownloadInfo[]>(qk.downloads, (list) => list?.filter((x) => x.id !== event.id));
      return;
    case 'update':
      void qc.invalidateQueries({ queryKey: ['admin', 'update'] });
      return;
    case 'party': {
      // Only a room this page is in (the player's useParty keeps it).
      const key = ['party', event.code];
      if (!qc.getQueryState(key)) return;
      qc.setQueryData<PartyState | null>(key, (prev) => (event.state === null ? null : !prev || event.state.rev >= prev.rev ? event.state : { ...prev, members: event.state.members }));
      return;
    }
    case 'hello':
      return;
  }
}

// ── Connection ───────────────────────────────────────────────────────────

type Listener = (e: ServerEvent) => void;
const listeners = new Set<Listener>();
let source: EventSource | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let closeTimer: ReturnType<typeof setTimeout> | null = null;
let attempt = 0;
let hadError = false;
const reconnectListeners = new Set<() => void>();

function dispatch(raw: MessageEvent<string>) {
  let data: ServerEvent;
  try {
    data = JSON.parse(raw.data) as ServerEvent;
  } catch {
    return;
  }
  if (!data || typeof data !== 'object' || !('type' in data)) {
    // Named events may omit "type" in their payload: recover it from the event name.
    if (raw.type && raw.type !== 'message') data = { ...(data as object), type: raw.type } as ServerEvent;
    else return;
  }
  for (const l of listeners) {
    try {
      l(data);
    } catch (err) {
      console.error('[sse] listener failed', err);
    }
  }
}

function open() {
  if (source || typeof EventSource === 'undefined') return;
  const es = new EventSource('/api/events', { withCredentials: true });
  source = es;
  es.onopen = () => {
    attempt = 0;
    if (hadError) {
      hadError = false;
      for (const fn of reconnectListeners) fn();
    }
  };
  es.onmessage = dispatch;
  for (const t of EVENT_TYPES) es.addEventListener(t, dispatch as EventListener);
  es.onerror = () => {
    hadError = true;
    // The browser retries by itself while CONNECTING; a CLOSED source (HTTP error) needs a manual retry.
    if (es.readyState === EventSource.CLOSED) {
      es.close();
      source = null;
      scheduleRetry();
    }
  };
}

function scheduleRetry() {
  if (retryTimer || listeners.size === 0) return;
  const delay = Math.min(30_000, 1000 * 2 ** attempt) + Math.random() * 500;
  attempt++;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (listeners.size > 0) open();
  }, delay);
}

function close() {
  source?.close();
  source = null;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
}

/** Subscribe to server events; the connection opens with the first subscriber. */
export function subscribeServerEvents(listener: Listener): () => void {
  listeners.add(listener);
  if (closeTimer) {
    clearTimeout(closeTimer);
    closeTimer = null;
  }
  open();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      closeTimer = setTimeout(close, 2000);
    }
  };
}

/** Called after the stream recovers from an error (events may have been missed). */
export function onServerEventsReconnect(fn: () => void): () => void {
  reconnectListeners.add(fn);
  return () => reconnectListeners.delete(fn);
}

/** Reconnect after sign-in (cookie changed). */
export function restartServerEvents(): void {
  close();
  if (listeners.size > 0) open();
}

/** Re-open when the PWA comes back to the foreground (iOS kills background connections). */
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && listeners.size > 0 && (!source || source.readyState === EventSource.CLOSED)) {
      source = null;
      hadError = true;
      open();
    }
  });
}
