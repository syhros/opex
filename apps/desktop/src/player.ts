/**
 * The bridge's main-process half: turns NativeLoadRequest / control calls into mpv commands,
 * and mpv's observed properties into NativePlayerState snapshots and discrete events.
 */
import type { NativeLoadRequest, NativePlayerEvent, NativePlayerState, NativeSubtitle, NativeSubtitleStyle } from '@opex/shared';
import { trackIdForStreamIndex, type Mpv, type MpvTrack } from './mpv';
import { overlayEvent, usesOverlay, type OsdDims } from './subOverlay';

export const INITIAL_STATE: NativePlayerState = {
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

const num = (v: unknown, fallback = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

/** Fold one mpv property change into the state. Pure. */
export function applyProperty(state: NativePlayerState, name: string, value: unknown): NativePlayerState {
  switch (name) {
    case 'time-pos':
      return { ...state, timeS: num(value, state.timeS) };
    case 'duration':
      return { ...state, durationS: num(value) };
    case 'pause':
      return { ...state, paused: value === true };
    case 'paused-for-cache':
      return { ...state, buffering: value === true };
    case 'seeking':
      return { ...state, seeking: value === true };
    case 'volume':
      return { ...state, volume: Math.max(0, Math.min(1, num(value, 100) / 100)) };
    case 'mute':
      return { ...state, muted: value === true };
    case 'demuxer-cache-duration':
      return { ...state, cacheS: num(value) };
    case 'eof-reached':
      return { ...state, ended: value === true };
    case 'video-params': {
      const p = (value ?? {}) as { w?: number; h?: number };
      return { ...state, width: num(p.w), height: num(p.h) };
    }
    case 'frame-drop-count':
      return { ...state, droppedFrames: num(value) };
    case 'hwdec-current':
      return { ...state, hwdec: typeof value === 'string' && value !== 'no' && value !== '' ? value : null };
    case 'video-codec':
      return { ...state, videoCodec: typeof value === 'string' ? value : null };
    case 'audio-codec-name':
      return { ...state, audioCodec: typeof value === 'string' ? value : null };
    default:
      return state;
  }
}

/** "opex Inter" is the web app's Inter (Medium, Bold), shipped in assets/fonts for mpv. */
const MPV_FONTS: Record<NonNullable<NativeSubtitleStyle['font']>, string> = {
  sans: 'opex Inter',
  serif: 'Georgia',
  mono: 'Consolas',
  rounded: 'Arial Rounded MT Bold',
};
/** The same colours as the browser player's (web lib/subtitles.ts CUE_COLORS). */
const MPV_COLOURS: Record<NonNullable<NativeSubtitleStyle['color']>, string> = {
  white: '#FFFFFF',
  yellow: '#FFE14D',
  cyan: '#5CE1FF',
  green: '#7DFF8A',
};
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/**
 * mpv properties for the opex subtitle style. They style plain-text subtitles (SRT, WebVTT)
 * like the browser player does; ASS subtitles keep their own styling (sub-ass-override=scale).
 * Size and height are mpv's sub-scale / sub-pos (100 = mpv's own bottom margin, so a lift of
 * N% is sub-pos 100-N). The background is a box (libass's background-box, in sub-back-color,
 * which is also mpv's shadow colour), so a drop shadow only applies when there's no box.
 * The box is one block round every line (no darker overlap between lines, unlike opaque-box).
 * Plain-text tracks with a box are drawn by subOverlay.ts instead (it pads the box either side
 * only); these settings are mpv's own rendering, for any other track.
 */
export function subtitleStyleProps(style: NativeSubtitleStyle): Record<string, string | number> {
  const props: Record<string, string | number> = { 'sub-scale': clamp(style.scale, 0.3, 4) };
  if (style.position === 'top') Object.assign(props, { 'sub-pos': 3, 'sub-align-y': 'top' });
  else {
    const lift = clamp(style.lift ?? (style.position === 'raised' ? 12 : 0), 0, 60);
    Object.assign(props, { 'sub-pos': Math.round((100 - lift) * 10) / 10, 'sub-align-y': 'bottom' });
  }
  if (style.font && MPV_FONTS[style.font]) props['sub-font'] = MPV_FONTS[style.font];
  if (style.color && MPV_COLOURS[style.color]) props['sub-color'] = MPV_COLOURS[style.color];
  if (typeof style.bold === 'boolean') props['sub-bold'] = style.bold ? 'yes' : 'no';
  if (typeof style.background === 'number' || style.edge) {
    const bg = clamp(style.background ?? 0.5, 0, 1);
    const edge = style.edge ?? 'auto';
    const box = bg >= 0.02;
    const shadow = !box && (edge === 'shadow' || edge === 'raised' || (edge === 'auto' && bg < 0.3));
    const alpha = Math.round((box ? bg : 0.9) * 255)
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
    props['sub-border-style'] = box ? 'background-box' : 'outline-and-shadow';
    props['sub-back-color'] = `#${alpha}000000`;
    props['sub-shadow-offset'] = shadow ? (edge === 'raised' ? 1.5 : 2) : 0;
    props['sub-outline-color'] = '#FF000000';
    props['sub-outline-size'] = edge === 'outline' ? 2 : edge === 'raised' ? 0.7 : box ? 0.5 : 0;
  }
  return props;
}

export class PlayerController {
  private state: NativePlayerState = { ...INITIAL_STATE };
  private tracks: MpvTrack[] = [];
  private pendingLoad: NativeLoadRequest | null = null;
  private emitTimer: NodeJS.Timeout | null = null;
  private lastTimeEmit = 0;
  /** The subtitle overlay (subOverlay.ts): the style, mpv's current text and window size. */
  private subStyle: NativeSubtitleStyle | null = null;
  private subText = '';
  private osd: OsdDims | null = null;
  private overlayOn = false;
  private overlayShown = false;

  constructor(
    private readonly mpv: Mpv,
    private readonly emit: (e: NativePlayerEvent) => void,
  ) {
    mpv.on('property', (name, value) => this.onProperty(name, value));
    mpv.on('event', (name, data) => void this.onEvent(name, data));
  }

  private onProperty(name: string, value: unknown) {
    if (name === 'track-list') {
      this.tracks = Array.isArray(value) ? (value as MpvTrack[]) : [];
      this.drawSubtitle();
      return;
    }
    if (name === 'sub-text/ass') {
      this.subText = typeof value === 'string' ? value : '';
      this.drawSubtitle();
      return;
    }
    if (name === 'osd-dimensions') {
      const d = value as Partial<OsdDims> | null;
      this.osd = d && typeof d.w === 'number' && typeof d.h === 'number' ? { w: d.w, h: d.h, mt: num(d.mt), mb: num(d.mb), ml: num(d.ml), mr: num(d.mr) } : null;
      this.drawSubtitle();
      return;
    }
    const prev = this.state;
    this.state = applyProperty(prev, name, value);
    if (name === 'eof-reached' && value === true && !prev.ended && this.state.loaded) this.emit({ type: 'ended' });
    // time-pos changes many times a second: send at most ~4 state updates per second for it,
    // everything else (pause, buffering, volume…) immediately.
    if (name === 'time-pos') {
      const now = Date.now();
      if (now - this.lastTimeEmit >= 250) this.flush();
      else if (!this.emitTimer) this.emitTimer = setTimeout(() => this.flush(), 250 - (now - this.lastTimeEmit));
    } else this.flush();
  }

  private flush() {
    if (this.emitTimer) clearTimeout(this.emitTimer);
    this.emitTimer = null;
    this.lastTimeEmit = Date.now();
    this.emit({ type: 'state', state: this.state });
  }

  private async onEvent(name: string, data: Record<string, unknown>) {
    if (name === 'file-loaded') {
      const req = this.pendingLoad;
      this.pendingLoad = null;
      this.tracks = ((await this.mpv.get('track-list').catch(() => [])) as MpvTrack[]) ?? [];
      if (req) {
        if (req.audioStreamIndex != null) await this.setAudioTrack(req.audioStreamIndex);
        await this.setSubtitle(req.subtitle);
      }
      // mpv only reports `pause` when it changes, so read it rather than trust the reset state.
      const pause = await this.mpv.get('pause').catch(() => undefined);
      const paused = typeof pause === 'boolean' ? pause : this.state.paused;
      this.state = { ...this.state, paused, loaded: true, ended: false };
      this.emit({ type: 'loaded' });
      this.flush();
    } else if (name === 'seek') {
      this.emit({ type: 'seeking' });
    } else if (name === 'playback-restart') {
      this.emit({ type: 'seeked' });
    } else if (name === 'end-file') {
      if (data.reason === 'error') {
        const detail = typeof data.file_error === 'string' ? data.file_error : 'unknown error';
        this.emit({ type: 'error', message: `mpv couldn’t play this file (${detail})` });
      }
    }
  }

  /**
   * Draw the current subtitle as an overlay when subOverlay.ts handles the track (mpv's own
   * rendering of it hidden), or hand it back to mpv.
   */
  private drawSubtitle() {
    const m = this.mpv;
    const codec = this.tracks.find((t) => t.type === 'sub' && t.selected)?.codec;
    const on = usesOverlay(this.subStyle, codec);
    if (on !== this.overlayOn) {
      this.overlayOn = on;
      void m.set('sub-visibility', !on).catch(() => undefined);
    }
    const ev = on && this.subStyle && this.osd ? overlayEvent(this.subText, this.subStyle, this.osd) : '';
    if (ev && this.osd) {
      this.overlayShown = true;
      void m.command('osd-overlay', 1, 'ass-events', ev, this.osd.w, this.osd.h, 0, false, false).catch(() => undefined);
    } else if (this.overlayShown) {
      this.overlayShown = false;
      void m.command('osd-overlay', 1, 'none', '', 0, 0, 0, false, false).catch(() => undefined);
    }
  }

  /** Change the subtitle style while playing. */
  async setSubtitleStyle(style: NativeSubtitleStyle): Promise<void> {
    this.subStyle = style;
    for (const [k, v] of Object.entries(subtitleStyleProps(style))) await this.mpv.set(k, v);
    this.drawSubtitle();
  }

  snapshot(): NativePlayerState {
    return this.state;
  }

  async load(req: NativeLoadRequest): Promise<void> {
    this.pendingLoad = req;
    // `pause` is set to false below. mpv sends no change event when it was already false
    // (the usual case), so the state must say so itself or the page shows a paused player.
    this.state = { ...INITIAL_STATE, paused: false, volume: this.state.volume, muted: this.state.muted };
    this.flush();
    const m = this.mpv;
    // Options that apply to the next file: start position, then reset per-file choices.
    await m.set('start', req.startS > 0 ? `+${req.startS.toFixed(3)}` : 'none');
    await m.set('sub-delay', req.subtitleDelayS ?? 0);
    await m.set('sub-speed', req.subtitleSpeed ?? 1);
    if (req.subtitleStyle) await this.setSubtitleStyle(req.subtitleStyle);
    if (req.title) await m.set('force-media-title', req.title);
    await m.set('pause', false);
    await m.command('loadfile', req.url, 'replace');
  }

  async setAudioTrack(streamIndex: number | null): Promise<void> {
    if (streamIndex == null) return void (await this.mpv.set('aid', 'auto').catch(() => undefined));
    const id = trackIdForStreamIndex(this.tracks, 'audio', streamIndex);
    if (id != null) await this.mpv.set('aid', id).catch(() => undefined);
  }

  async setSubtitle(sub: NativeSubtitle): Promise<void> {
    const m = this.mpv;
    // External files added earlier stay in the track list; drop them so a list never grows.
    for (const t of this.tracks.filter((x) => x.type === 'sub' && x.external)) await m.command('sub-remove', t.id).catch(() => undefined);
    if (sub.kind === 'off') return void (await m.set('sid', 'no').catch(() => undefined));
    if (sub.kind === 'embedded') {
      const id = trackIdForStreamIndex(this.tracks, 'sub', sub.streamIndex);
      await m.set('sid', id ?? 'no').catch(() => undefined);
      return;
    }
    await m.command('sub-add', sub.url, 'select', sub.title ?? '', sub.language ?? '').catch(() => undefined);
    this.tracks = ((await m.get('track-list').catch(() => this.tracks)) as MpvTrack[]) ?? this.tracks;
  }

  async stop(): Promise<void> {
    this.pendingLoad = null;
    await this.mpv.command('stop').catch(() => undefined);
    this.state = { ...INITIAL_STATE, volume: this.state.volume, muted: this.state.muted };
    this.flush();
  }
}
