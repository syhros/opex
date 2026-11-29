/**
 * Native playback in the opex desktop app (window.opexNative → mpv).
 *
 * The player's controls, progress reporter, skip intro and stats all read the <video> element
 * and listen to its media events. Rather than a second player, the element is made to mirror
 * mpv: its playback properties (currentTime, paused, volume…) are overridden on the instance,
 * writes go to mpv, and mpv's state changes are dispatched as the usual media events. Detaching
 * deletes the overrides, so the element is an ordinary <video> again.
 */
import type {
  NativePlayerEvent,
  NativePlayerState,
  NativeSubtitle,
  NativeSubtitleStyle,
  OpexNativeBridge,
  PlaybackSession,
  UserPrefs,
} from '@opex/shared';

type SubtitleStyle = UserPrefs['subtitleStyle'];

export function getNativeBridge(): OpexNativeBridge | null {
  if (typeof window === 'undefined') return null;
  const b = (window as typeof window & { opexNative?: OpexNativeBridge }).opexNative;
  return b && b.version === 1 ? b : null;
}

/** Absolute URL for mpv (the page uses root-relative API paths). */
export function absoluteUrl(path: string, origin = window.location.origin): string {
  return new URL(path, origin).href;
}

/** ffprobe index of the chosen audio stream, for direct play (HLS carries a single audio track). */
export function nativeAudioIndex(s: PlaybackSession): number | null {
  if (s.streamType !== 'direct' || s.selectedAudioId == null) return null;
  return s.audioTracks.find((t) => t.streamId === s.selectedAudioId)?.streamIndex ?? null;
}

/**
 * How mpv shows a subtitle: an embedded stream of the file it plays (direct play), else the
 * subtitle file from the server (original ASS keeps its styling; everything else as WebVTT).
 * Null = mpv can't show it here (image subtitles outside direct play are burned in instead).
 */
export function nativeSubtitleFor(s: PlaybackSession, streamId: number | null, origin?: string): NativeSubtitle | null {
  if (streamId == null) return { kind: 'off' };
  const track = s.subtitleTracks.find((t) => t.streamId === streamId);
  if (!track) return null;
  if (s.streamType === 'direct' && track.streamIndex != null) return { kind: 'embedded', streamIndex: track.streamIndex };
  if (track.imageBased) return s.decision.subtitle.delivery === 'burn' && s.decision.subtitle.streamId === streamId ? { kind: 'off' } : null;
  const delivery = s.subtitles.find((x) => x.streamId === streamId);
  const path = delivery?.assUrl ?? delivery?.vttUrl ?? `/api/stream/${s.sessionId}/subs/${streamId}.vtt`;
  return { kind: 'external', url: absoluteUrl(path, origin), title: track.label, language: track.language ?? undefined };
}

const SIZE_SCALE: Record<SubtitleStyle['size'], number> = { small: 0.85, medium: 1, large: 1.25, xlarge: 1.5 };

/** The whole subtitle style for mpv, so plain-text subtitles (SRT, WebVTT) look as they do in the browser. */
export function nativeSubtitleStyle(style: SubtitleStyle): NativeSubtitleStyle {
  return {
    scale: style.scale ?? SIZE_SCALE[style.size] ?? 1,
    position: style.position,
    ...(style.lift != null ? { lift: style.lift } : {}),
    font: style.font,
    color: style.color,
    background: style.background,
    edge: style.edge,
    bold: style.bold,
  };
}

/** Mirrored properties: deleted again on detach. */
const OVERRIDDEN = [
  'currentTime',
  'duration',
  'paused',
  'ended',
  'seeking',
  'volume',
  'muted',
  'playbackRate',
  'readyState',
  'currentSrc',
  'buffered',
  'error',
  'videoWidth',
  'videoHeight',
  'play',
  'pause',
  'load',
  'getVideoPlaybackQuality',
] as const;

export interface NativeVideo {
  /** Mark a new source (resets the mirrored state until mpv reports the file loaded). */
  setSource(url: string): void;
  /** mpv's window is up: make the page see-through so the picture shows. */
  showVideo(): void;
  detach(): void;
}

/** Make `video` mirror mpv through `bridge`. */
export function attachNativeVideo(video: HTMLVideoElement, bridge: OpexNativeBridge): NativeVideo {
  let st: NativePlayerState = {
    timeS: 0,
    durationS: 0,
    paused: true,
    buffering: false,
    seeking: false,
    ended: false,
    volume: 1,
    muted: false,
    cacheS: 0,
    loaded: false,
    width: 0,
    height: 0,
    droppedFrames: 0,
    hwdec: null,
    videoCodec: null,
    audioCodec: null,
  };
  let src = '';
  let seeking = false;
  let error: { code: number; message: string } | null = null;
  const fire = (type: string) => video.dispatchEvent(new Event(type));

  const define = (name: (typeof OVERRIDDEN)[number], desc: PropertyDescriptor) =>
    Object.defineProperty(video, name, { configurable: true, enumerable: false, ...desc });

  define('currentTime', {
    get: () => st.timeS,
    set: (t: number) => {
      if (!Number.isFinite(t)) return;
      st = { ...st, timeS: Math.max(0, t), ended: false };
      seeking = true;
      fire('seeking');
      bridge.seek(st.timeS);
    },
  });
  define('duration', { get: () => (st.durationS > 0 ? st.durationS : NaN) });
  define('paused', { get: () => st.paused });
  define('ended', { get: () => st.ended });
  define('seeking', { get: () => seeking || st.seeking });
  define('volume', {
    get: () => st.volume,
    set: (v: number) => {
      st = { ...st, volume: Math.max(0, Math.min(1, v)) };
      bridge.setVolume(st.volume);
      fire('volumechange');
    },
  });
  define('muted', {
    get: () => st.muted,
    set: (m: boolean) => {
      st = { ...st, muted: !!m };
      bridge.setMuted(st.muted);
      fire('volumechange');
    },
  });
  define('playbackRate', { get: () => 1, set: () => undefined });
  define('readyState', { get: () => (st.loaded ? 4 : 0) });
  define('currentSrc', { get: () => src });
  define('buffered', {
    get: (): TimeRanges => {
      const has = st.loaded && st.cacheS > 0;
      return {
        length: has ? 1 : 0,
        start: () => st.timeS,
        end: () => st.timeS + st.cacheS,
      };
    },
  });
  define('error', { get: () => error });
  define('videoWidth', { get: () => st.width });
  define('videoHeight', { get: () => st.height });
  define('play', {
    value: () => {
      if (st.ended) {
        st = { ...st, ended: false, timeS: 0 };
        bridge.seek(0);
      }
      bridge.play();
      return Promise.resolve();
    },
  });
  define('pause', { value: () => bridge.pause() });
  define('load', { value: () => undefined });
  define('getVideoPlaybackQuality', {
    value: () => ({ droppedVideoFrames: st.droppedFrames, totalVideoFrames: 0, corruptedVideoFrames: 0, creationTime: performance.now() }),
  });

  const onEvent = (e: NativePlayerEvent) => {
    switch (e.type) {
      case 'state': {
        const prev = st;
        // A local seek leads mpv's time report until mpv has caught up.
        st = seeking ? { ...e.state, timeS: prev.timeS } : e.state;
        if (prev.durationS !== st.durationS) fire('durationchange');
        if (prev.timeS !== st.timeS) fire('timeupdate');
        if (prev.cacheS !== st.cacheS) fire('progress');
        if (prev.volume !== st.volume || prev.muted !== st.muted) fire('volumechange');
        if (prev.paused && !st.paused) {
          fire('play');
          if (!st.buffering && st.loaded) fire('playing');
        } else if (!prev.paused && st.paused) fire('pause');
        if (!prev.buffering && st.buffering) fire('waiting');
        else if (prev.buffering && !st.buffering && !st.paused && st.loaded) fire('playing');
        break;
      }
      case 'loaded':
        error = null;
        st = { ...st, loaded: true };
        fire('loadedmetadata');
        fire('loadeddata');
        fire('canplay');
        if (!st.paused) fire('playing');
        break;
      case 'seeking':
        if (!seeking) {
          seeking = true;
          fire('seeking');
        }
        break;
      case 'seeked':
        seeking = false;
        fire('seeked');
        fire('timeupdate');
        fire('canplay');
        if (!st.paused) fire('playing');
        break;
      case 'ended':
        st = { ...st, ended: true };
        fire('ended');
        break;
      case 'error':
        error = { code: 4, message: e.message };
        fire('error');
        break;
    }
  };
  const off = bridge.onEvent(onEvent);

  return {
    setSource(url) {
      src = url;
      seeking = false;
      error = null;
      st = { ...st, loaded: false, ended: false, timeS: 0, durationS: 0, cacheS: 0 };
      fire('emptied');
    },
    showVideo() {
      document.documentElement.classList.add('opex-native-video');
    },
    detach() {
      off();
      for (const name of OVERRIDDEN) delete (video as unknown as Record<string, unknown>)[name];
      document.documentElement.classList.remove('opex-native-video');
      void bridge.stop();
    },
  };
}
