/**
 * POST /api/progress every 10s while playing, and on pause, seek, ended, pagehide and
 * visibilitychange→hidden (keepalive). Flags creditsReached once the credits start.
 */
import type { PlaybackSession, ProgressInput } from '@opex/shared';
import { useEffect, useRef, type RefObject } from 'react';
import { api } from '@/lib/api';
import { getDeviceId } from '@/lib/device';
import { reportablePosition } from '@/lib/resumePosition';

/** `playlistId`: played from a playlist, so the progress is the playlist's (not the title's). */
export function useProgressReporter(videoRef: RefObject<HTMLVideoElement | null>, session: PlaybackSession | null, playlistId?: number) {
  const lastSent = useRef<{ pos: number; state: string } | null>(null);
  const played = useRef(false);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !session) return;
    const duration = () => (session.durationS > 0 ? session.durationS : Number.isFinite(video.duration) ? video.duration : 0);

    let lastGood = 0;
    const onTime = () => {
      if (video.readyState > 0 && video.currentSrc && video.currentTime > 0) lastGood = video.currentTime;
    };

    const send = (state: ProgressInput['state'], keepalive = false) => {
      if (!played.current) return;
      const positionS = reportablePosition(video, lastGood, duration(), state === 'stopped');
      if (!Number.isFinite(positionS)) return;
      const last = lastSent.current;
      if (last && last.state === state && Math.abs(last.pos - positionS) < 1 && state !== 'stopped') return;
      lastSent.current = { pos: positionS, state };
      const body: ProgressInput = {
        itemId: session.itemId,
        positionS,
        durationS: duration(),
        state,
        sessionId: session.sessionId,
        deviceId: getDeviceId(),
        creditsReached: session.creditsStartS != null && positionS >= session.creditsStartS ? true : undefined,
        playlistId,
      };
      void api.post('/api/progress', body, { keepalive }).catch(() => undefined);
    };

    const onPlaying = () => {
      played.current = true;
    };
    const onPause = () => {
      if (!video.ended) send('paused');
    };
    const onSeeked = () => send('seeking');
    const onEnded = () => send('stopped');
    const onHide = () => send(video.paused ? 'paused' : 'playing', true);
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') onHide();
    };
    const interval = setInterval(() => {
      if (!video.paused && !video.ended) send('playing');
    }, 10_000);

    video.addEventListener('timeupdate', onTime);
    video.addEventListener('seeked', onTime);
    video.addEventListener('playing', onPlaying);
    video.addEventListener('pause', onPause);
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('ended', onEnded);
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(interval);
      video.removeEventListener('timeupdate', onTime);
      video.removeEventListener('seeked', onTime);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('ended', onEnded);
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onVisibility);
      // Leaving the player or switching session (quality/audio): record the position.
      if (!video.ended) send('paused', true);
    };
  }, [videoRef, session, playlistId]);
}
