/**
 * Contract between the opex desktop app and the web player.
 *
 * The desktop app's preload exposes `window.opexNative` (an {@link OpexNativeBridge}). When it is
 * present the player sends {@link NATIVE_MPV_PROFILE} and plays through mpv instead of <video>;
 * when it is absent nothing changes. Types only: no runtime code, so both sides stay in step.
 */

/** Which subtitle mpv shows. */
export type NativeSubtitle =
  | { kind: 'off' }
  /** A subtitle stream inside the playing file, by its ffprobe stream index. */
  | { kind: 'embedded'; streamIndex: number }
  /** A subtitle file mpv fetches itself (external .srt/.ass, or WebVTT for HLS sessions). */
  | { kind: 'external'; url: string; title?: string; language?: string };

export interface NativeSubtitleStyle {
  /** Multiplier on mpv's default subtitle size. */
  scale: number;
  position: 'bottom' | 'raised' | 'top';
  /** Distance of bottom subtitles from the bottom, % of the picture (the "Height above bottom" slider). */
  lift?: number;
  font?: 'sans' | 'serif' | 'mono' | 'rounded';
  color?: 'white' | 'yellow' | 'cyan' | 'green';
  /** Background box opacity, 0-1. */
  background?: number;
  edge?: 'auto' | 'none' | 'shadow' | 'outline' | 'raised';
  bold?: boolean;
}

export interface NativeLoadRequest {
  /** Absolute URL of the stream (the original file for direct play, or the HLS master). */
  url: string;
  startS: number;
  /** ffprobe index of the audio stream to play; null = the file's default. */
  audioStreamIndex: number | null;
  subtitle: NativeSubtitle;
  /** Window/media title. */
  title?: string;
  subtitleDelayS?: number;
  /** Multiplier for subtitle times (mpv's sub-speed): fixes a file timed for another frame rate. */
  subtitleSpeed?: number;
  subtitleStyle?: NativeSubtitleStyle;
}

export interface NativePlayerState {
  timeS: number;
  durationS: number;
  paused: boolean;
  /** Waiting for data (cache underrun) or seeking. */
  buffering: boolean;
  seeking: boolean;
  ended: boolean;
  /** 0–1. */
  volume: number;
  muted: boolean;
  /** Seconds of media buffered ahead of timeS. */
  cacheS: number;
  /** A file is open and its metadata known. */
  loaded: boolean;
  width: number;
  height: number;
  droppedFrames: number;
  /** Hardware decoder in use (e.g. "d3d11va"), null for software. */
  hwdec: string | null;
  videoCodec: string | null;
  audioCodec: string | null;
}

export type NativePlayerEvent =
  | { type: 'state'; state: NativePlayerState }
  | { type: 'loaded' }
  | { type: 'seeking' }
  | { type: 'seeked' }
  | { type: 'ended' }
  | { type: 'error'; message: string };

/** Hardware media keys and tray actions, forwarded to the page. */
export type NativeMediaKey = 'playpause' | 'next' | 'previous' | 'stop';

export interface NativeVideoRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What the pop-out player window shows. */
export interface NativePopOutInfo {
  title: string;
  playing: boolean;
}

/** From the pop-out window: back to the app (full size), or close the player. */
export type NativePopOutAction = 'back' | 'close';

export interface OpexNativeBridge {
  readonly version: 1;
  /** "mpv 0.40.0" etc., or null when mpv isn't available. */
  playerVersion(): Promise<string | null>;
  load(req: NativeLoadRequest): Promise<void>;
  play(): void;
  pause(): void;
  seek(timeS: number): void;
  setVolume(volume: number): void;
  setMuted(muted: boolean): void;
  setAudioTrack(streamIndex: number | null): void;
  setSubtitle(subtitle: NativeSubtitle): void;
  setSubtitleDelay(seconds: number): void;
  /** Older desktop apps don't have it. */
  setSubtitleSpeed?(speed: number): void;
  setSubtitleStyle(style: NativeSubtitleStyle): void;
  /** Stop playback and hide the video surface. */
  stop(): Promise<void>;
  /**
   * Where the picture goes, in CSS pixels from the page's top-left: the mini player's box, or
   * null for the whole window. Optional: desktop builds before the mini player don't have it.
   */
  setVideoRect?(rect: NativeVideoRect | null): void | Promise<unknown>;
  /**
   * The pop-out player (picture in picture): the picture in a small window of its own, on top
   * of other apps. Info opens it or updates it; null puts the picture back in the app.
   * Optional: older desktop builds don't have it.
   */
  popOut?(info: NativePopOutInfo | null): void;
  onPopOut?(listener: (action: NativePopOutAction) => void): () => void;
  onEvent(listener: (e: NativePlayerEvent) => void): () => void;
  onMediaKey(listener: (key: NativeMediaKey) => void): () => void;
}
