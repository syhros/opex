/**
 * Watch together in the player: join the room, follow its play, pause and seek, tell it about
 * ours, and report where we are (and when we're loading) every few seconds.
 *
 * Changes the player makes itself (loading, resuming, our own catch-up jumps) aren't sent to
 * the room: only ones that follow a tap or key press, and are more than a moment out from it.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { PartyState } from '@opex/shared';
import { ApiError, api, beacon } from '@/lib/api';
import { clockOffset, driftAction, partyPosition } from '@/lib/party';
import { toast } from '@/lib/toast';

export const partyKey = (code: string | null) => ['party', code] as const;

export function useParty(videoRef: RefObject<HTMLVideoElement | null>, initialCode: string | undefined, enabled: boolean) {
  const qc = useQueryClient();
  const [code, setCode] = useState<string | null>(initialCode ? initialCode.toUpperCase() : null);
  const [closed, setClosed] = useState(false);
  const offset = useRef(0);
  const bestRtt = useRef(Infinity);
  // Events our own changes will cause, so they aren't sent back to the room.
  const expect = useRef({ play: 0, pause: 0, seek: 0 });
  const buffering = useRef(false);
  const joinedAt = useRef(0);

  const timed = useCallback(async (run: () => Promise<PartyState>) => {
    const t0 = Date.now();
    const s = await run();
    const t1 = Date.now();
    // The quickest round trip gives the truest clock.
    if (t1 - t0 <= bestRtt.current) {
      bestRtt.current = t1 - t0;
      offset.current = clockOffset(t0, t1, s.now);
    }
    return s;
  }, []);

  const q = useQuery({
    queryKey: partyKey(code),
    queryFn: () => timed(() => api.post<PartyState>(`/api/party/${code}/join`)),
    enabled: enabled && !!code,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const state = enabled && code ? (q.data ?? null) : null;
  const refetch = q.refetch;
  useEffect(() => {
    if (q.data) joinedAt.current = Date.now();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per room joined
  }, [q.data?.code]);
  // The server closed it (or it was never there).
  useEffect(() => {
    if (q.error instanceof ApiError && q.error.status === 404) setClosed(true);
  }, [q.error]);
  useEffect(() => {
    if (code && q.isSuccess && q.data === null) setClosed(true);
  }, [code, q.isSuccess, q.data]);
  // Gone (the server restarted, or an old invite): stop following it and say so, rather than
  // still showing "2 watching" while each player goes its own way.
  useEffect(() => {
    if (!closed || !code) return;
    toast({ title: 'The Watch together room has closed', description: 'You’re watching on your own now. Start a new room to watch together again.' });
    qc.removeQueries({ queryKey: partyKey(code) });
    setCode(null);
    setClosed(false);
    const v = videoRef.current;
    if (v) v.playbackRate = 1;
  }, [closed, code, qc, videoRef]);

  const serverNow = () => Date.now() + offset.current;

  /** Line the video up with the room. */
  const apply = useCallback(() => {
    const v = videoRef.current;
    const s = qc.getQueryData<PartyState | null>(partyKey(code));
    if (!v || !s || v.readyState < 1) return;
    const target = partyPosition(s, Date.now() + offset.current);
    if (Math.abs(v.currentTime - target) > 1) {
      expect.current.seek++;
      v.currentTime = target;
    }
    if (s.playing && v.paused) {
      expect.current.play++;
      void v.play().catch(() => {
        expect.current.play = Math.max(0, expect.current.play - 1);
      });
    } else if (!s.playing && !v.paused) {
      expect.current.pause++;
      v.pause();
    }
    if (!s.playing) v.playbackRate = 1;
  }, [code, qc, videoRef]);

  useEffect(() => {
    if (state) apply();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on each change to the room's play state
  }, [state?.rev, state?.code, apply]);

  // Every second while playing: small drift is fixed by speed, large by a jump.
  useEffect(() => {
    if (!state) return;
    const video = videoRef.current;
    const t = window.setInterval(() => {
      const v = videoRef.current;
      const s = qc.getQueryData<PartyState | null>(partyKey(code));
      if (!v || !s || !s.playing || v.paused || v.seeking || v.readyState < 3) return;
      const a = driftAction(v.currentTime - partyPosition(s, serverNow()));
      if ('seek' in a) apply();
      else if (v.playbackRate !== a.rate) v.playbackRate = a.rate;
    }, 1000);
    return () => {
      window.clearInterval(t);
      if (video) video.playbackRate = 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs per room
  }, [state?.code, apply]);

  const send = useCallback(
    (action: 'play' | 'pause' | 'seek', positionS: number) => {
      if (!code) return;
      void timed(() => api.post<PartyState>(`/api/party/${code}/control`, { action, positionS }))
        .then((s) => qc.setQueryData(partyKey(code), s))
        .catch(async (err: unknown) => {
          // Dropped from the room while away: join again, then do what was asked.
          if (!(err instanceof ApiError) || err.status !== 403) return;
          const r = await refetch();
          if (r.data) void api.post<PartyState>(`/api/party/${code}/control`, { action, positionS }).then((s) => qc.setQueryData(partyKey(code), s), () => undefined);
        });
    },
    [code, qc, timed, refetch],
  );

  const report = useCallback(() => {
    const v = videoRef.current;
    if (!code || !v) return;
    void timed(() => api.post<PartyState>(`/api/party/${code}/report`, { positionS: v.currentTime, buffering: buffering.current }))
      .then((s) => {
        const prev = qc.getQueryData<PartyState | null>(partyKey(code));
        if (!prev || s.rev >= prev.rev) qc.setQueryData(partyKey(code), s);
      })
      .catch((err: unknown) => {
        if (!(err instanceof ApiError)) return; // offline for a moment: the next report tries again
        if (err.status === 404) setClosed(true);
        // Dropped after a minute without word (the connection went): the room is still there, so join it again.
        else if (err.status === 403) void refetch();
      });
  }, [code, qc, timed, videoRef, refetch]);

  // Our player's own events: send what the viewer did; report loading.
  useEffect(() => {
    const v = videoRef.current;
    if (!state || !v) return;
    const byViewer = () => {
      const ua = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
      return Date.now() - joinedAt.current > 2000 && (ua ? ua.isActive : true);
    };
    const onPlay = () => {
      if (expect.current.play > 0) return void expect.current.play--;
      if (byViewer()) send('play', v.currentTime);
    };
    const onPause = () => {
      if (expect.current.pause > 0) return void expect.current.pause--;
      if (v.ended) return;
      if (byViewer()) send('pause', v.currentTime);
    };
    const onSeeked = () => {
      if (expect.current.seek > 0) return void expect.current.seek--;
      const s = qc.getQueryData<PartyState | null>(partyKey(code));
      if (!s || Math.abs(v.currentTime - partyPosition(s, serverNow())) < 1.5) return;
      if (byViewer()) send('seek', v.currentTime);
      // Not the viewer (the player loading or resuming): back to where the room is.
      else apply();
    };
    const onWaiting = () => {
      if (buffering.current) return;
      buffering.current = true;
      report();
    };
    const onReady = () => {
      if (!buffering.current) return;
      buffering.current = false;
      report();
    };
    const onLoaded = () => apply();
    v.addEventListener('play', onPlay);
    v.addEventListener('pause', onPause);
    v.addEventListener('seeked', onSeeked);
    v.addEventListener('waiting', onWaiting);
    v.addEventListener('playing', onReady);
    v.addEventListener('canplay', onReady);
    v.addEventListener('loadedmetadata', onLoaded);
    const t = window.setInterval(report, 5000);
    return () => {
      v.removeEventListener('play', onPlay);
      v.removeEventListener('pause', onPause);
      v.removeEventListener('seeked', onSeeked);
      v.removeEventListener('waiting', onWaiting);
      v.removeEventListener('playing', onReady);
      v.removeEventListener('canplay', onReady);
      v.removeEventListener('loadedmetadata', onLoaded);
      window.clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- per room and video
  }, [state?.code, videoRef.current, send, report, apply]);

  // Leaving the player leaves the room.
  useEffect(() => {
    if (!code || !enabled) return;
    const c = code;
    return () => beacon('POST', `/api/party/${c}/leave`);
  }, [code, enabled]);

  const start = useCallback(
    async (itemId: number) => {
      const s = await timed(() => api.post<PartyState>('/api/party', { itemId }));
      qc.setQueryData(partyKey(s.code), s);
      joinedAt.current = Date.now();
      setClosed(false);
      setCode(s.code);
      // The room starts where this player is.
      const v = videoRef.current;
      if (v) {
        const r = await api.post<PartyState>(`/api/party/${s.code}/control`, { action: v.paused ? 'pause' : 'play', positionS: v.currentTime });
        qc.setQueryData(partyKey(s.code), r);
      }
      return s;
    },
    [qc, timed, videoRef],
  );

  const leave = useCallback(() => {
    if (code) void api.post(`/api/party/${code}/leave`).catch(() => undefined);
    qc.removeQueries({ queryKey: partyKey(code) });
    setCode(null);
    setClosed(false);
    const v = videoRef.current;
    if (v) v.playbackRate = 1;
  }, [code, qc, videoRef]);

  const setWaitForAll = useCallback(
    (on: boolean) => {
      if (!code) return;
      void api
        .put<PartyState>(`/api/party/${code}/settings`, { waitForAll: on })
        .then((s) => qc.setQueryData(partyKey(code), s))
        .catch(() => undefined);
    },
    [code, qc],
  );

  return { code, state, closed, joining: q.isFetching && !q.data, start, leave, setWaitForAll };
}
