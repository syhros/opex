/** Media Session API (lock screen / Control Centre) helpers. */
import type { ItemSummary } from '@opex/shared';
import { imageUrl } from '@/lib/images';
import { episodeCode } from './format';

export interface MediaSessionHandlers {
  play: () => void;
  pause: () => void;
  seekBy: (deltaS: number) => void;
  seekTo: (t: number) => void;
  previous?: (() => void) | null;
  next?: (() => void) | null;
  skipBackS: number;
  skipForwardS: number;
}

export function mediaMetadataFor(item: ItemSummary): { title: string; artist: string; album: string; artwork: MediaImage[] } {
  const isEp = item.kind === 'episode';
  const title = isEp ? item.title : item.title;
  const artist = isEp ? [item.showTitle, episodeCode(item.seasonNumber, item.episodeNumber, item.episodeEnd)].filter(Boolean).join(' · ') : item.year ? String(item.year) : 'opex';
  const art = isEp ? (item.still ?? item.poster) : (item.poster ?? item.backdrop);
  const artwork: MediaImage[] = art
    ? [256, 512, 960].map((w) => ({ src: new URL(imageUrl(art.id, w, 'jpeg'), window.location.origin).href, sizes: `${w}x${Math.round((w * (art.height ?? 3)) / (art.width ?? 2))}`, type: 'image/jpeg' }))
    : [];
  return { title, artist, album: isEp ? (item.showTitle ?? 'opex') : 'opex', artwork };
}

export function setMediaSession(item: ItemSummary, h: MediaSessionHandlers): () => void {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return () => undefined;
  const ms = navigator.mediaSession;
  try {
    ms.metadata = new MediaMetadata(mediaMetadataFor(item));
  } catch {
    /* MediaMetadata unsupported */
  }
  const set = (action: MediaSessionAction, fn: MediaSessionActionHandler | null) => {
    try {
      ms.setActionHandler(action, fn);
    } catch {
      /* action unsupported */
    }
  };
  set('play', () => h.play());
  set('pause', () => h.pause());
  set('seekbackward', (d) => h.seekBy(-(d.seekOffset ?? h.skipBackS)));
  set('seekforward', (d) => h.seekBy(d.seekOffset ?? h.skipForwardS));
  set('seekto', (d) => {
    if (d.seekTime != null) h.seekTo(d.seekTime);
  });
  set('previoustrack', h.previous ? () => h.previous?.() : null);
  set('nexttrack', h.next ? () => h.next?.() : null);
  return () => {
    for (const a of ['play', 'pause', 'seekbackward', 'seekforward', 'seekto', 'previoustrack', 'nexttrack'] as MediaSessionAction[]) set(a, null);
    try {
      ms.metadata = null;
    } catch {
      /* ignore */
    }
  };
}

export function setPositionState(duration: number, position: number, playbackRate: number): void {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || !navigator.mediaSession.setPositionState) return;
  if (!(duration > 0) || !Number.isFinite(duration)) return;
  try {
    navigator.mediaSession.setPositionState({ duration, position: Math.min(Math.max(0, position), duration), playbackRate: playbackRate || 1 });
  } catch {
    /* ignore */
  }
}
