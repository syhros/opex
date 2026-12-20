/**
 * Playback session lifecycle: create (POST /api/playback/sessions) → attach to <video>
 * (direct src, native HLS, or dynamically imported hls.js) → ping every 30s → stop on unmount /
 * pagehide (beacon to /stop). Replacement sessions (quality/audio/subtitle switches, Auto
 * step-down after stalls, retry) resume at the current position.
 *
 * In the desktop app (window.opexNative) the stream goes to mpv instead; the <video> element
 * then mirrors mpv (lib/native.ts), so everything reading it works unchanged.
 */
import {
  autoQuality,
  stepDown,
  type CapabilityProfile,
  type CreateSessionInput,
  type NativeSubtitleStyle,
  type PlaybackSession,
  type QualityId,
} from '@opex/shared';
import type Hls from 'hls.js';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { api, ApiError, beacon, errorMessage } from '@/lib/api';
import { measureBandwidth } from '@/lib/bandwidth';
import { shouldUseNativeHls } from '@/lib/capabilities';
import { getDeviceId } from '@/lib/device';
import { absoluteUrl, attachNativeVideo, getNativeBridge, nativeAudioIndex, nativeSubtitleFor, type NativeVideo } from '@/lib/native';
import { StallTracker } from '@/lib/stalls';
import { hlsSubtitleIndex, isSubtitleKind, matchSubtitleTrack } from '@/lib/textTracks';

export type ConcreteQuality = Exclude<QualityId, 'auto'>;

export interface SessionChoice {
  /** User's menu choice (auto by default from prefs). */
  quality: QualityId;
  /** When Auto stepped down / "try a lower quality": the concrete step to request. */
  forcedStep: ConcreteQuality | null;
  audioStreamId: number | null | undefined;
  /** undefined = server default from prefs; null = off. */
  subtitleStreamId: number | null | undefined;
}

export type PlaybackStatus = 'loading' | 'ready' | 'error';

interface Options {
  itemId: number;
  /** A particular file of the item (else the server picks). */
  fileId?: number;
  profile: CapabilityProfile;
  initialQuality: QualityId;
  /** Explicit start (from ?t=); otherwise the server resumes. */
  startS?: number;
  /** Playing from this playlist: the server resumes from the playlist's own progress. */
  playlistId?: number;
  onNotice?: (msg: string) => void;
  /** Streams drawn by the styled ASS renderer: their native/hls.js track stays hidden. */
  isStyledRef?: RefObject<(streamId: number | null) => boolean>;
  /** Desktop app: subtitle delay and style handed to mpv when a stream loads. */
  nativeSubtitlesRef?: RefObject<{ delayS: number; speed: number; style: NativeSubtitleStyle }>;
}

export function usePlaybackSession(videoRef: RefObject<HTMLVideoElement | null>, opts: Options) {
  const { itemId, fileId, profile, playlistId } = opts;
  const [session, setSession] = useState<PlaybackSession | null>(null);
  const [status, setStatus] = useState<PlaybackStatus>('loading');
  const [error, setError] = useState<string | null>(null);
  const [choice, setChoice] = useState<SessionChoice>({
    quality: opts.initialQuality,
    forcedStep: null,
    audioStreamId: undefined,
    subtitleStreamId: undefined,
  });
  const [activeSubtitle, setActiveSubtitle] = useState<number | null>(null);
  const [measuredBps, setMeasuredBps] = useState<number | null>(null);

  const sessionRef = useRef<PlaybackSession | null>(null);
  const choiceRef = useRef(choice);
  choiceRef.current = choice;
  const activeSubRef = useRef<number | null>(null);
  activeSubRef.current = activeSubtitle;
  const hlsRef = useRef<Hls | null>(null);
  const seqRef = useRef(0);
  const stallsRef = useRef(new StallTracker());
  const recoveredRef = useRef(false);
  /** Stop with an error, unless the stream only needs reopening (set below, once markError exists). */
  const failRef = useRef<(msg: string) => void>(() => undefined);
  const noticeRef = useRef(opts.onNotice);
  noticeRef.current = opts.onNotice;
  const bridgeRef = useRef(getNativeBridge());
  const nativeRef = useRef<NativeVideo | null>(null);
  const nativeSubsRef = opts.nativeSubtitlesRef;

  const destroyHls = () => {
    hlsRef.current?.destroy();
    hlsRef.current = null;
  };

  /** Show the chosen subtitle via native text tracks or hls.js. */
  const styledRef = opts.isStyledRef;
  const applySubtitle = useCallback((chosen: number | null) => {
    const video = videoRef.current;
    const s = sessionRef.current;
    if (!video || !s) return;
    if (nativeRef.current && bridgeRef.current) {
      bridgeRef.current.setSubtitle(nativeSubtitleFor(s, chosen) ?? { kind: 'off' });
      return;
    }
    const streamId = chosen != null && styledRef?.current?.(chosen) ? null : chosen;
    const hls = hlsRef.current;
    if (hls) {
      const idx = hlsSubtitleIndex(s.subtitles, streamId);
      hls.subtitleTrack = idx;
      hls.subtitleDisplay = idx >= 0;
    }
    const tracks = Array.from(video.textTracks).filter((t) => isSubtitleKind(t.kind));
    // hls.js manages its own tracks: only touch native ones when not using hls.js (or for sidecars).
    if (hls && s.subtitles.every((x) => x.vttUrl === null)) return;
    const idx = matchSubtitleTrack(tracks, s.subtitles, streamId);
    tracks.forEach((t, i) => {
      t.mode = i === idx ? 'showing' : 'disabled';
    });
  }, [videoRef, styledRef]);

  /** Re-apply the active subtitle (e.g. the styled renderer took over or gave up). */
  const refreshSubtitle = useCallback(() => applySubtitle(activeSubRef.current), [applySubtitle]);

  const stopSession = useCallback((s: PlaybackSession | null) => {
    if (!s) return;
    beacon('POST', `/api/playback/sessions/${encodeURIComponent(s.sessionId)}/stop`);
  }, []);

  const attach = useCallback(
    async (s: PlaybackSession, startAt: number, seq: number) => {
      const video = videoRef.current;
      if (!video) return;
      destroyHls();
      recoveredRef.current = false;
      stallsRef.current.grace();
      const native = nativeRef.current;
      const bridge = bridgeRef.current;
      if (native && bridge) {
        native.setSource(s.url);
        const subs = nativeSubsRef?.current;
        const item = s.item;
        try {
          await bridge.load({
            url: absoluteUrl(s.url),
            startS: startAt,
            audioStreamIndex: nativeAudioIndex(s),
            subtitle: nativeSubtitleFor(s, activeSubRef.current) ?? { kind: 'off' },
            title: item.kind === 'episode' && item.showTitle ? `${item.showTitle} · ${item.title}` : item.title,
            subtitleDelayS: subs?.delayS ?? 0,
            subtitleSpeed: subs?.speed ?? 1,
            subtitleStyle: subs?.style,
          });
          if (seq === seqRef.current) native.showVideo();
        } catch (e) {
          if (seq !== seqRef.current) return;
          setError(errorMessage(e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
          setStatus('error');
        }
        return;
      }
      video.removeAttribute('src');
      // The server starts HLS on a segment start; begin just inside it so the player picks that
      // segment, not the previous one (whose last frame can end short of the boundary). This
      // holds for hls.js and for native HLS (Safari) alike.
      const at = s.streamType === 'hls' && startAt > 0 ? startAt + 0.1 : startAt;
      const seekOnMeta = () => {
        if (at > 0.5 && Math.abs(video.currentTime - at) > 1) {
          try {
            video.currentTime = at;
          } catch {
            /* not seekable yet */
          }
        }
        applySubtitle(activeSubRef.current);
        void video.play().catch(() => {
          /* autoplay blocked: show the big play button */
        });
      };
      if (s.streamType === 'direct' || shouldUseNativeHls(video)) {
        video.addEventListener('loadedmetadata', seekOnMeta, { once: true });
        video.src = s.url;
        video.load();
        return;
      }
      const { default: HlsCtor } = await import('hls.js');
      if (seq !== seqRef.current) return;
      if (!HlsCtor.isSupported()) {
        video.addEventListener('loadedmetadata', seekOnMeta, { once: true });
        video.src = s.url;
        return;
      }
      const hls = new HlsCtor({
        maxBufferLength: 30,
        maxMaxBufferLength: 60,
        backBufferLength: 30,
        startPosition: at > 0 ? at : -1,
        // Bridge small timestamp gaps between segments instead of stalling at them.
        maxBufferHole: 0.5,
        enableWorker: true,
        renderTextTracksNatively: true,
        // Segments and subtitle chunks are made on demand from a (possibly slow) disk: give
        // the first byte longer than hls.js's 10 s before aborting and retrying.
        fragLoadPolicy: {
          default: {
            maxTimeToFirstByteMs: 30_000,
            maxLoadTimeMs: 120_000,
            timeoutRetry: { maxNumRetry: 4, retryDelayMs: 0, maxRetryDelayMs: 0 },
            errorRetry: { maxNumRetry: 6, retryDelayMs: 1000, maxRetryDelayMs: 8000 },
          },
        },
        xhrSetup: (xhr) => {
          xhr.withCredentials = true;
        },
      });
      hlsRef.current = hls;
      hls.on(HlsCtor.Events.MANIFEST_PARSED, () => {
        applySubtitle(activeSubRef.current);
        void video.play().catch(() => undefined);
      });
      hls.on(HlsCtor.Events.SUBTITLE_TRACKS_UPDATED, () => applySubtitle(activeSubRef.current));
      hls.on(HlsCtor.Events.ERROR, (_e, data) => {
        // The server found nothing it can read from here (a damaged file, or one still downloading).
        // hls.js would keep asking (it has no other quality to switch to), so stop and say so now.
        if (data.response?.code === 422) {
          hls.stopLoad();
          setError('opex can’t read the file from this point. It may be damaged, or not fully downloaded. Try playing from earlier or later.');
          setStatus('error');
          return;
        }
        if (!data.fatal) return;
        if (data.type === HlsCtor.ErrorTypes.MEDIA_ERROR && !recoveredRef.current) {
          recoveredRef.current = true;
          hls.recoverMediaError();
          return;
        }
        if (data.type === HlsCtor.ErrorTypes.NETWORK_ERROR && !recoveredRef.current) {
          recoveredRef.current = true;
          hls.startLoad();
          return;
        }
        failRef.current('This video stopped: the connection to opex dropped.');
      });
      hls.loadSource(s.url);
      hls.attachMedia(video);
    },
    [videoRef, applySubtitle, nativeSubsRef],
  );

  /** Create (or replace) the session with `next` choices at `startS`. */
  const open = useCallback(
    async (next: SessionChoice, startS: number | undefined) => {
      const seq = ++seqRef.current;
      setStatus('loading');
      setError(null);
      try {
        let bps: number | undefined;
        if (next.quality === 'auto' && !next.forcedStep) {
          const m = await measureBandwidth();
          if (m) {
            bps = m;
            setMeasuredBps(m);
          }
        }
        const prev = sessionRef.current;
        const body: CreateSessionInput = {
          itemId,
          fileId,
          profile,
          quality: next.forcedStep ?? next.quality,
          measuredBps: next.forcedStep ? undefined : bps,
          audioStreamId: next.audioStreamId,
          subtitleStreamId: next.subtitleStreamId,
          startS,
          replaceSessionId: prev?.sessionId,
          deviceId: getDeviceId(),
          playlistId,
        };
        const s = await api.post<PlaybackSession>('/api/playback/sessions', body);
        if (seq !== seqRef.current) {
          stopSession(s);
          return;
        }
        sessionRef.current = s;
        setSession(s);
        const sub = next.subtitleStreamId === undefined ? s.selectedSubtitleId : next.subtitleStreamId;
        activeSubRef.current = sub;
        setActiveSubtitle(sub);
        setStatus('ready');
        // The server snaps HLS starts to a segment start (s.startS); direct play keeps the exact time.
        await attach(s, s.streamType === 'hls' ? s.startS : (startS ?? s.startS), seq);
      } catch (e) {
        if (seq !== seqRef.current) return;
        setError(errorMessage(e));
        setStatus('error');
      }
    },
    [itemId, fileId, profile, playlistId, attach, stopSession],
  );

  // First session.
  const startRef = useRef(opts.startS);
  useEffect(() => {
    const video = videoRef.current;
    if (video && bridgeRef.current) nativeRef.current = attachNativeVideo(video, bridgeRef.current);
    void open(choiceRef.current, startRef.current);
    const seqBox = seqRef; // bump on unmount so in-flight creates are discarded
    const sessionBox = sessionRef;
    const onHide = () => stopSession(sessionRef.current);
    window.addEventListener('pagehide', onHide);
    return () => {
      seqBox.current++;
      window.removeEventListener('pagehide', onHide);
      destroyHls();
      nativeRef.current?.detach();
      nativeRef.current = null;
      stopSession(sessionBox.current);
      sessionBox.current = null;
      if (video) {
        video.removeAttribute('src');
        video.load();
      }
    };
  }, [open, stopSession, videoRef]);

  // Keepalive ping every 30s. A playing stream the server no longer knows starts again from here.
  useEffect(() => {
    if (!session) return;
    const t = setInterval(() => {
      const positionS = videoRef.current?.currentTime ?? 0;
      void api
        .post<{ alive: boolean }>(`/api/playback/sessions/${encodeURIComponent(session.sessionId)}/ping`, { positionS })
        .then((r) => {
          if (!r.alive && videoRef.current && !videoRef.current.paused) void reopenIfLost();
        })
        .catch(() => undefined);
    }, 30_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reopenIfLost reads refs only
  }, [session, videoRef]);

  const currentTime = () => {
    const v = videoRef.current;
    const s = sessionRef.current;
    if (!v) return s?.startS ?? 0;
    // Nothing has played from this stream yet (still loading, or it couldn't load): the video
    // still says 0, so a new audio track or quality keeps the start it was opened at.
    if (!nativeRef.current && s && v.played.length === 0 && v.currentTime === 0) return s.startS;
    return v.currentTime;
  };

  const replace = useCallback(
    (patch: Partial<SessionChoice>) => {
      const next = { ...choiceRef.current, ...patch };
      setChoice(next);
      void open(next, currentTime());
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- currentTime reads refs only
    [open],
  );

  const setQuality = useCallback((q: QualityId) => replace({ quality: q, forcedStep: null }), [replace]);
  const setAudio = useCallback((id: number) => replace({ audioStreamId: id }), [replace]);

  const setSubtitle = useCallback(
    (streamId: number | null) => {
      const s = sessionRef.current;
      if (!s) return;
      const burning = s.decision.subtitle.delivery === 'burn';
      const opt = s.subtitleTracks.find((t) => t.streamId === streamId);
      // mpv shows any subtitle of a direct-play file, and text subtitles of any session.
      const nativeShows = !!nativeRef.current && streamId !== null && !burning && nativeSubtitleFor(s, streamId) !== null;
      if (streamId === null) {
        if (burning) return replace({ subtitleStreamId: null });
        setChoice((c) => ({ ...c, subtitleStreamId: null }));
        setActiveSubtitle(null);
        activeSubRef.current = null;
        applySubtitle(null);
        return;
      }
      if (opt?.imageBased && !nativeShows) {
        noticeRef.current?.('This subtitle forces a transcode, so playback restarts briefly.');
        return replace({ subtitleStreamId: streamId });
      }
      const delivered = nativeShows || s.subtitles.some((x) => x.streamId === streamId);
      if (delivered && !burning) {
        setChoice((c) => ({ ...c, subtitleStreamId: streamId }));
        setActiveSubtitle(streamId);
        activeSubRef.current = streamId;
        applySubtitle(streamId);
        return;
      }
      replace({ subtitleStreamId: streamId });
    },
    [replace, applySubtitle],
  );

  /** Concrete quality the session currently plays at. */
  const resolved: ConcreteQuality | null = session?.resolvedQuality ?? null;

  const lowerQuality = useCallback(() => {
    const s = sessionRef.current;
    const from: ConcreteQuality = s?.resolvedQuality ?? (choiceRef.current.forcedStep ?? autoQuality(measuredBps));
    const step = stepDown(from, s?.decision.targetBitrate ?? null);
    replace({ forcedStep: step, quality: choiceRef.current.quality });
    return step;
  }, [replace, measuredBps]);

  /** Call from the video's `waiting` handler. */
  const onStall = useCallback(() => {
    const video = videoRef.current;
    if (!video || video.seeking) return;
    if (choiceRef.current.quality !== 'auto') return;
    if (stallsRef.current.record()) {
      const s = sessionRef.current;
      if (s && s.resolvedQuality !== '1') {
        const step = lowerQuality();
        noticeRef.current?.(`Lowered quality to ${step === 'original' ? 'Original' : `${step} Mbps`} to avoid buffering.`);
      }
    }
  }, [videoRef, lowerQuality]);

  const onSeeking = useCallback(() => stallsRef.current.grace(), []);

  const retry = useCallback(() => replace({}), [replace]);

  /**
   * The stream stopped. If the server has forgotten this session (it restarted, as it does to
   * update, or it ended it), start a new one from the same point instead of showing an error.
   * While the server is away, keep asking for about 90 seconds. At most once a minute, so a
   * stream that really can't play still ends in the error.
   */
  const lostRef = useRef(0);
  const reopenIfLost = useCallback(async (): Promise<boolean> => {
    const s = sessionRef.current;
    if (!s || nativeRef.current || Date.now() - lostRef.current < 60_000) return false;
    lostRef.current = Date.now();
    const at = currentTime();
    for (let i = 0; i < 30; i++) {
      if (s !== sessionRef.current) return true;
      const r = await api
        .post<{ alive: boolean }>(`/api/playback/sessions/${encodeURIComponent(s.sessionId)}/ping`, { positionS: at })
        .then((x) => (x.alive ? 'alive' : 'gone'))
        .catch((e: unknown) => (e instanceof ApiError && e.status < 500 ? 'alive' : null));
      if (r === 'alive') return false;
      if (r === 'gone') {
        if (i > 0) noticeRef.current?.('Reconnected.');
        void open(choiceRef.current, at);
        return true;
      }
      if (i === 0) noticeRef.current?.('Lost the connection to opex. Reconnecting…');
      await new Promise((res) => setTimeout(res, 3000));
    }
    return false;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- currentTime reads refs only
  }, [open]);

  const markError = useCallback(
    (msg: string) => {
      void reopenIfLost().then((reopened) => {
        if (reopened) return;
        setError(msg);
        setStatus('error');
      });
    },
    [reopenIfLost],
  );
  failRef.current = markError;

  return {
    session,
    status,
    error,
    choice,
    resolved,
    measuredBps,
    activeSubtitle,
    refreshSubtitle,
    hlsRef,
    setQuality,
    setAudio,
    setSubtitle,
    lowerQuality,
    retry,
    onStall,
    onSeeking,
    applySubtitle,
    markError,
  };
}
