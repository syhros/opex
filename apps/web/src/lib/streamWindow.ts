/**
 * Stream window: a clean copy of the player (no controls, no overlays) in its own window, for
 * sharing in Discord / OBS. The player publishes its <video> on `window.opexStreamFeed`; the
 * window (/stream, opened with window.open so it can reach its opener) draws that element's
 * frames — and the subtitles on screen — onto a canvas of a fixed shape every frame. Drawing
 * into an ordinary (SDR) canvas gives a plain SDR picture that Discord captures as it is; for HDR
 * video, Chrome's conversion is dark, so the window brightens it back (see hdrCurve).
 * Everything is controlled from the player; settings are per device (localStorage).
 */
import { useEffect, useState, useSyncExternalStore, type RefObject } from 'react';
import type { UserPrefs } from '@opex/shared';
import type { PictureMode } from './picture';

export type StreamShape = '16:9' | '21:9' | '4:3' | 'video';
export type StreamSize = 720 | 900 | 1080 | 1440;

export interface StreamSettings {
  shape: StreamShape;
  /** Height of the picture in real (device) pixels. */
  size: StreamSize;
  /** Snap the window back to the shape after it's resized by hand. */
  lockShape: boolean;
  picture: PictureMode;
  subtitles: boolean;
  /** 'off', 'default' (the system output) or an output device id. */
  sound: string;
  /** How much to brighten HDR video, 0 (off: Chrome's own, dark) to 100 (bright). See hdrWhiteNits. */
  hdrLevel: number;
  /** Lift the blacks a little, as an OBS capture of the player does. */
  hdrLift: boolean;
}

export interface StreamFeed {
  video: HTMLVideoElement;
  pictureArea: { top: number; bottom: number; left: number; right: number } | null;
  subtitleStyle: UserPrefs['subtitleStyle'];
  title: string;
  /** The video arrives as HDR (played as-is, not converted by the server). */
  hdr: boolean;
}

type Capturable = HTMLMediaElement & { captureStream?: () => MediaStream };

declare global {
  interface Window {
    /** Set by the player (in the main window) while it's open. */
    opexStreamFeed?: StreamFeed | null;
    /** The stream window, as seen from the main window (it registers itself here). */
    opexStreamWindow?: Window | null;
  }
}

export const STREAM_SHAPES: { value: StreamShape; label: string }[] = [
  { value: '16:9', label: '16:9' },
  { value: '21:9', label: '21:9' },
  { value: '4:3', label: '4:3' },
  { value: 'video', label: 'Film' },
];
export const STREAM_SIZES: { value: StreamSize; label: string }[] = [
  { value: 720, label: '720p' },
  { value: 900, label: '900p' },
  { value: 1080, label: '1080p' },
  { value: 1440, label: '1440p' },
];

/** Slider positions of the named looks (Like OBS also lifts the blacks). */
export const HDR_PRESETS = { off: 0, obs: 18, standard: 80, bright: 100 } as const;

const KEY = 'opex:stream-window';
const WINDOW_NAME = 'opex-stream';

export const DEFAULT_STREAM_SETTINGS: StreamSettings = { shape: '16:9', size: 1080, lockShape: true, picture: 'fit', subtitles: true, sound: 'off', hdrLevel: 50, hdrLift: false };

export function parseStreamSettings(raw: string | null): StreamSettings {
  const d = DEFAULT_STREAM_SETTINGS;
  let o: Partial<Record<keyof StreamSettings, unknown>> = {};
  try {
    o = raw ? (JSON.parse(raw) as typeof o) : {};
  } catch {
    o = {};
  }
  if (!o || typeof o !== 'object') o = {};
  // Before the slider, the setting was a named step.
  const legacy = (o as { hdr?: unknown }).hdr;
  return {
    shape: STREAM_SHAPES.some((s) => s.value === o.shape) ? (o.shape as StreamShape) : d.shape,
    size: STREAM_SIZES.some((s) => s.value === o.size) ? (o.size as StreamSize) : d.size,
    lockShape: typeof o.lockShape === 'boolean' ? o.lockShape : d.lockShape,
    picture: o.picture === 'crop' || o.picture === 'fill' ? o.picture : 'fit',
    subtitles: typeof o.subtitles === 'boolean' ? o.subtitles : d.subtitles,
    sound: typeof o.sound === 'string' && o.sound ? o.sound : d.sound,
    hdrLevel: typeof o.hdrLevel === 'number' && Number.isFinite(o.hdrLevel) ? Math.round(Math.min(100, Math.max(0, o.hdrLevel))) : legacyLevel(legacy) ?? d.hdrLevel,
    hdrLift: typeof o.hdrLift === 'boolean' ? o.hdrLift : legacy === 'obs' || legacy === 'soft' ? true : d.hdrLift,
  };
}

function legacyLevel(v: unknown): number | null {
  if (v === 'off') return HDR_PRESETS.off;
  if (v === 'obs' || v === 'soft') return HDR_PRESETS.obs;
  if (v === 'standard') return HDR_PRESETS.standard;
  if (v === 'bright') return HDR_PRESETS.bright;
  return null;
}

// ── settings store (shared by every window of this origin through localStorage) ──
const subs = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cached = DEFAULT_STREAM_SETTINGS;

export function readStreamSettings(): StreamSettings {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    /* ignore */
  }
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cached = parseStreamSettings(raw);
  }
  return cached;
}

export function storeStreamSettings(patch: Partial<StreamSettings>): void {
  const next = { ...readStreamSettings(), ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
  for (const s of subs) s();
}

function subscribe(fn: () => void): () => void {
  subs.add(fn);
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY || e.key === null) fn();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    subs.delete(fn);
    window.removeEventListener('storage', onStorage);
  };
}

export function useStreamSettings(): StreamSettings {
  return useSyncExternalStore(subscribe, readStreamSettings, () => DEFAULT_STREAM_SETTINGS);
}

// ── HDR brightness ──
/**
 * Chrome draws HDR (PQ) video into an SDR canvas at about 410 nits = full white (measured with
 * test patterns: 10 → 43, 50 → 98, 100 → 135, 203 → 187 out of 255, whatever the film's metadata),
 * rolling brighter highlights off towards white. Films put white at about 100 nits, so a whole
 * picture comes out at roughly a quarter of the light it should. The fix: scale the light back
 * so a chosen brightness lands at white, easing highlights into a shoulder instead of clipping them.
 * The slider moves that white point smoothly from Chrome's 410 nits (0, no change) to 70 nits
 * (100); a normal SDR copy is 100 nits (80). "Like OBS" copies an OBS capture of the HDR player
 * (measured from screenshots of both side by side): white at about 300 nits (18), plus a small
 * lift of the blacks (0 → ~17).
 */
const CHROME_WHITE_NITS = 410;
const BRIGHTEST_WHITE_NITS = 70;
const OBS_LIFT = 0.0056;

/** The brightness (nits) that a slider position puts at full white. */
export function hdrWhiteNits(level: number): number {
  const p = Math.min(100, Math.max(0, level)) / 100;
  return CHROME_WHITE_NITS * Math.pow(BRIGHTEST_WHITE_NITS / CHROME_WHITE_NITS, p);
}

/** Whether the curve changes anything (so the window can skip the filter). */
export function hdrActive(level: number, lift: boolean): boolean {
  return level > 0 || lift;
}

const srgbDecode = (v: number) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
const srgbEncode = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);

/** Output for one channel (0–1, sRGB-encoded) of Chrome's HDR → SDR picture. */
export function hdrCurve(level: number, liftBlacks: boolean, value: number): number {
  if (!hdrActive(level, liftBlacks)) return value;
  const white = hdrWhiteNits(level);
  const lift = liftBlacks ? OBS_LIFT : 0;
  const knee = 0.75;
  const t = srgbDecode(Math.min(1, Math.max(0, value))) * (CHROME_WHITE_NITS / white);
  // Above the knee, a long rational shoulder: highlights keep some detail instead of flattening.
  const u = (t - knee) / (1 - knee);
  const y = t <= knee ? t : knee + (1 - knee) * (u / (1 + u));
  return srgbEncode(Math.min(1, lift + (1 - lift) * y));
}

/**
 * Is the picture the video element is showing HDR? Read from a decoded frame, which is the truth
 * even when a transcode kept HDR without saying so. null = can't tell (no frame / no WebCodecs).
 */
export function frameIsHdr(video: HTMLVideoElement): boolean | null {
  const VF = (globalThis as { VideoFrame?: new (src: CanvasImageSource) => { colorSpace?: { transfer?: string | null }; close(): void } }).VideoFrame;
  if (!VF || video.readyState < 2 || !video.videoWidth) return null;
  try {
    const f = new VF(video);
    const t = f.colorSpace?.transfer ?? null;
    f.close();
    return t ? t === 'pq' || t === 'hlg' : null;
  } catch {
    return null;
  }
}

/** The curve as an SVG feComponentTransfer table (one value per 8-bit input). */
export function hdrTable(level: number, lift: boolean): string {
  const out: string[] = [];
  for (let i = 0; i < 256; i++) out.push(hdrCurve(level, lift, i / 255).toFixed(4));
  return out.join(' ');
}

// ── geometry ──
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
type Size = { w: number; h: number };
type Area = StreamFeed['pictureArea'] | undefined;

/** Width / height the stream should have. 'video' follows the picture (bars cropped if asked). */
export function shapeAspect(shape: StreamShape, video: Size | null, area?: Area): number {
  if (shape === '21:9') return 21 / 9;
  if (shape === '4:3') return 4 / 3;
  if (shape === 'video' && video && video.w > 0 && video.h > 0) {
    const a = area ?? { top: 0, bottom: 0, left: 0, right: 0 };
    const r = (video.w * (1 - a.left - a.right)) / (video.h * (1 - a.top - a.bottom));
    return Number.isFinite(r) && r > 0.2 && r < 5 ? r : 16 / 9;
  }
  return 16 / 9;
}

/** The largest rect of `aspect` centred in `box` (the rest is black). */
export function fitRect(box: Size, aspect: number, at: { x: number; y: number } = { x: 0, y: 0 }): Rect {
  if (!(box.w > 0 && box.h > 0 && aspect > 0)) return { x: at.x, y: at.y, w: 0, h: 0 };
  const w = Math.min(box.w, box.h * aspect);
  const h = w / aspect;
  return { x: at.x + (box.w - w) / 2, y: at.y + (box.h - h) / 2, w, h };
}

/**
 * Where to draw the video inside the stage:
 * - `src`/`dst`: the part of the frame to draw and where (fit = all of it, crop = without the
 *   baked-in black bars, fill = covering the stage, edges trimmed);
 * - `frame`: where the whole frame sits in "fit" (styled subtitles are laid out on that);
 * - `visible`: the on-screen picture (plain subtitles stay inside it).
 */
export function pictureRects(stage: Rect, video: Size, mode: PictureMode, area?: Area): { src: Rect; dst: Rect; frame: Rect; visible: Rect } {
  const full: Rect = { x: 0, y: 0, w: video.w, h: video.h };
  const frame = fitRect(stage, video.w / video.h, stage);
  if (mode === 'fill') {
    const sa = stage.w / stage.h;
    const va = video.w / video.h;
    const src = va > sa ? { x: (video.w - video.h * sa) / 2, y: 0, w: video.h * sa, h: video.h } : { x: 0, y: (video.h - video.w / sa) / 2, w: video.w, h: video.w / sa };
    return { src, dst: { ...stage }, frame, visible: { ...stage } };
  }
  if (mode === 'crop' && area && area.top + area.bottom + area.left + area.right > 0) {
    const src = { x: video.w * area.left, y: video.h * area.top, w: video.w * (1 - area.left - area.right), h: video.h * (1 - area.top - area.bottom) };
    if (src.w > 0 && src.h > 0) {
      const dst = fitRect(stage, src.w / src.h, stage);
      return { src, dst, frame, visible: dst };
    }
  }
  return { src: full, dst: frame, frame, visible: frame };
}

/**
 * Window content size (CSS px) for a stream `heightPx` real pixels tall, shrunk to fit the
 * screen, plus the outer size to ask for (the browser's frame added back on).
 */
export function windowTarget(o: { aspect: number; heightPx: number; dpr: number; chrome: Size; avail: Size }): { inner: Size; outer: Size } {
  const dpr = o.dpr > 0 ? o.dpr : 1;
  let h = o.heightPx / dpr;
  let w = h * o.aspect;
  const scale = Math.min(1, (o.avail.w - o.chrome.w) / w, (o.avail.h - o.chrome.h) / h);
  if (scale > 0 && scale < 1) {
    w *= scale;
    h *= scale;
  }
  const inner = { w: Math.round(w), h: Math.round(h) };
  return { inner, outer: { w: inner.w + o.chrome.w, h: inner.h + o.chrome.h } };
}

// ── main-window side ──
export function getStreamWindow(): Window | null {
  try {
    const w = window.opexStreamWindow;
    return w && !w.closed ? w : null;
  } catch {
    return null;
  }
}

/** Open (or bring forward) the stream window. Call from a click: browsers block popups otherwise. */
export function openStreamWindow(settings: StreamSettings = readStreamSettings()): Window | null {
  const existing = getStreamWindow();
  if (existing) {
    existing.focus();
    return existing;
  }
  const { inner } = windowTarget({
    aspect: shapeAspect(settings.shape === 'video' ? '16:9' : settings.shape, null),
    heightPx: settings.size,
    dpr: window.devicePixelRatio,
    chrome: { w: 16, h: 40 },
    avail: { w: screen.availWidth, h: screen.availHeight },
  });
  const left = Math.max(0, Math.round((screen.availWidth - inner.w) / 2));
  const top = Math.max(0, Math.round((screen.availHeight - inner.h) / 2));
  const w = window.open('/stream', WINDOW_NAME, `popup=yes,width=${inner.w},height=${inner.h},left=${left},top=${top}`);
  if (w) window.opexStreamWindow = w;
  return w;
}

export function closeStreamWindow(): void {
  getStreamWindow()?.close();
  window.opexStreamWindow = null;
}

/** Is the stream window open, and is the browser showing it (Chrome stops drawing covered or minimised windows)? */
export function useStreamWindowState(): { open: boolean; hidden: boolean } {
  const read = () => {
    const w = getStreamWindow();
    let hidden = false;
    try {
      hidden = !!w && w.document.visibilityState === 'hidden';
    } catch {
      /* not loaded yet */
    }
    return { open: !!w, hidden };
  };
  const [state, setState] = useState(read);
  useEffect(() => {
    const t = setInterval(() => {
      const next = read();
      setState((s) => (s.open === next.open && s.hidden === next.hidden ? s : next));
    }, 1000);
    return () => clearInterval(t);
  }, []);
  return state;
}

/** The player: publish its video (and what's needed to draw it) for the stream window. */
export function useStreamFeed(videoRef: RefObject<HTMLVideoElement | null>, feed: Omit<StreamFeed, 'video'> | null): void {
  const { pictureArea, subtitleStyle, title, hdr } = feed ?? {};
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !subtitleStyle) return;
    const mine: StreamFeed = { video, pictureArea: pictureArea ?? null, subtitleStyle, title: title ?? '', hdr: !!hdr };
    window.opexStreamFeed = mine;
    return () => {
      if (window.opexStreamFeed === mine) window.opexStreamFeed = null;
    };
  }, [videoRef, pictureArea, subtitleStyle, title, hdr]);
}

export function canPickSoundOutput(): boolean {
  return typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype && typeof (HTMLMediaElement.prototype as Capturable).captureStream === 'function';
}

/**
 * Optional second copy of the sound for the stream, sent to another output (e.g. a virtual
 * cable). Played from the main window, where the click that started playback counts for autoplay.
 */
export function useStreamSound(videoRef: RefObject<HTMLVideoElement | null>, sound: string, active: boolean): void {
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !active || sound === 'off' || !canPickSoundOutput()) return;
    const audio = new Audio();
    let stream: MediaStream | null = null;
    const attach = () => {
      try {
        stream ??= (video as Capturable).captureStream!();
        audio.srcObject = stream;
        void audio.play().catch(() => undefined);
      } catch {
        /* no frames yet: try again on the next loadeddata */
      }
    };
    const sync = () => {
      audio.muted = video.muted;
      audio.volume = video.volume;
    };
    void (audio as HTMLAudioElement & { setSinkId(id: string): Promise<void> }).setSinkId(sound === 'default' ? '' : sound).catch(() => undefined);
    sync();
    attach();
    video.addEventListener('loadeddata', attach);
    video.addEventListener('volumechange', sync);
    return () => {
      video.removeEventListener('loadeddata', attach);
      video.removeEventListener('volumechange', sync);
      audio.pause();
      audio.srcObject = null;
    };
  }, [videoRef, sound, active]);
}

/** Sound outputs; names are hidden until the browser has been allowed to list them. */
export async function listSoundOutputs(askForNames = false): Promise<{ id: string; label: string }[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  if (askForNames) {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      for (const t of s.getTracks()) t.stop();
    } catch {
      /* refused */
    }
  }
  const all = await navigator.mediaDevices.enumerateDevices();
  return all
    .filter((d) => d.kind === 'audiooutput' && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications')
    .map((d) => ({ id: d.deviceId, label: d.label }));
}
