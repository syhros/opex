import { useEffect, useRef, useState } from 'react';
import type { PlaybackSession } from '@opex/shared';
import { api } from '@/lib/api';
import { readSubtitleOffset, readSubtitleSpeed, storeSubtitleOffset, storeSubtitleSpeed } from '@/lib/subtitles';

export interface SubtitleTiming {
  offset: number;
  speed: number;
}

/**
 * Subtitle timing (delay, and speed for a file timed for another frame rate), and where it's
 * kept. On this server it's kept with the file, per subtitle, for every viewer and device
 * (saved shortly after the last change, and before switching subtitle or leaving); on a
 * friend's server, in this browser, per title.
 */
export function useSubtitleTiming(opts: {
  itemId: number;
  /** False on a friend's server: timing is then kept in this browser. */
  ownServer: boolean;
  session: Pick<PlaybackSession, 'sessionId' | 'fileId' | 'subtitleTimings'> | null | undefined;
  activeSubtitle: number | null | undefined;
}): SubtitleTiming & { apply: (patch: Partial<SubtitleTiming>, source?: 'manual' | 'auto') => void } {
  const { itemId, ownServer, session, activeSubtitle } = opts;
  const [timing, setTiming] = useState<SubtitleTiming>(() => (ownServer ? { offset: 0, speed: 1 } : { offset: readSubtitleOffset(itemId), speed: readSubtitleSpeed(itemId) }));
  const timingRef = useRef(timing);
  const savedTimings = useRef(new Map<string, SubtitleTiming>());
  const pendingSave = useRef<{ timer: number; run: () => void } | null>(null);

  const show = (t: SubtitleTiming) => {
    timingRef.current = t;
    setTiming(t);
  };
  const flush = () => {
    const p = pendingSave.current;
    pendingSave.current = null;
    if (p) {
      window.clearTimeout(p.timer);
      p.run();
    }
  };

  const apply = (patch: Partial<SubtitleTiming>, source: 'manual' | 'auto' = 'manual') => {
    const next = {
      offset: patch.offset !== undefined ? Math.round(patch.offset * 10) / 10 : timingRef.current.offset,
      speed: patch.speed ?? timingRef.current.speed,
    };
    show(next);
    if (!ownServer) {
      storeSubtitleOffset(itemId, next.offset);
      storeSubtitleSpeed(itemId, next.speed);
      return;
    }
    const streamId = activeSubtitle;
    if (!session || streamId == null) return;
    savedTimings.current.set(`${session.fileId}:${streamId}`, next);
    const sid = session.sessionId;
    if (pendingSave.current) window.clearTimeout(pendingSave.current.timer);
    const run = () => {
      void api.put(`/api/playback/sessions/${encodeURIComponent(sid)}/subtitle-timing`, { streamId, offsetS: next.offset, speed: next.speed, source }).catch(() => undefined);
    };
    pendingSave.current = {
      timer: window.setTimeout(() => {
        pendingSave.current = null;
        run();
      }, 700),
      run,
    };
  };

  // Changing subtitle, or leaving: save what's pending first, then load the new one's timing.
  const key = ownServer && session && activeSubtitle != null ? `${session.fileId}:${activeSubtitle}` : null;
  useEffect(() => {
    if (!key || !session) return;
    const stored = session.subtitleTimings?.[String(activeSubtitle)];
    show(savedTimings.current.get(key) ?? (stored ? { offset: Math.round(stored.offsetS * 10) / 10, speed: stored.speed } : { offset: 0, speed: 1 }));
    return flush;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the file and subtitle
  }, [key]);

  return { ...timing, apply };
}
