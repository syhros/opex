import { describe, expect, it, vi } from 'vitest';
import { NATIVE_MPV_PROFILE, type NativePlayerEvent, type NativePlayerState, type OpexNativeBridge, type PlaybackSession, type TrackOption } from '@opex/shared';
import { attachNativeVideo, getNativeBridge, nativeAudioIndex, nativeSubtitleFor, nativeSubtitleStyle } from './native';
import { getCapabilities } from './capabilities';

function fakeBridge() {
  let listener: ((e: NativePlayerEvent) => void) | null = null;
  const bridge = {
    version: 1 as const,
    playerVersion: vi.fn(async () => 'mpv 0.40.0'),
    load: vi.fn(async () => undefined),
    play: vi.fn(),
    pause: vi.fn(),
    seek: vi.fn(),
    setVolume: vi.fn(),
    setMuted: vi.fn(),
    setAudioTrack: vi.fn(),
    setSubtitle: vi.fn(),
    setSubtitleDelay: vi.fn(),
    setSubtitleStyle: vi.fn(),
    stop: vi.fn(async () => undefined),
    onEvent: vi.fn((l: (e: NativePlayerEvent) => void) => {
      listener = l;
      return () => {
        listener = null;
      };
    }),
    onMediaKey: vi.fn(() => () => undefined),
  } satisfies OpexNativeBridge;
  return { bridge, emit: (e: NativePlayerEvent) => listener?.(e), hasListener: () => listener !== null };
}

const base: NativePlayerState = {
  timeS: 0,
  durationS: 7200,
  paused: false,
  buffering: false,
  seeking: false,
  ended: false,
  volume: 1,
  muted: false,
  cacheS: 0,
  loaded: true,
  width: 3840,
  height: 2160,
  droppedFrames: 0,
  hwdec: 'd3d11va',
  videoCodec: 'hevc',
  audioCodec: 'truehd',
};

describe('attachNativeVideo: the <video> element mirrors mpv', () => {
  it('reports mpv state through the element and its media events', () => {
    const video = document.createElement('video');
    const { bridge, emit } = fakeBridge();
    const nv = attachNativeVideo(video, bridge);
    nv.setSource('/api/stream/abc/direct');
    const seen: string[] = [];
    for (const t of ['loadedmetadata', 'canplay', 'playing', 'timeupdate', 'pause', 'play', 'waiting', 'seeked', 'ended', 'volumechange', 'error']) {
      video.addEventListener(t, () => seen.push(t));
    }

    emit({ type: 'state', state: { ...base, loaded: false, paused: true } });
    emit({ type: 'loaded' });
    expect(video.readyState).toBe(4);
    expect(video.currentSrc).toBe('/api/stream/abc/direct');
    emit({ type: 'state', state: { ...base, timeS: 12.5, cacheS: 30 } });
    expect(video.currentTime).toBe(12.5);
    expect(video.duration).toBe(7200);
    expect(video.paused).toBe(false);
    expect(video.buffered.length).toBe(1);
    expect(video.buffered.end(0)).toBe(42.5);
    expect(video.videoWidth).toBe(3840);

    emit({ type: 'state', state: { ...base, timeS: 13, paused: true } });
    expect(video.paused).toBe(true);
    emit({ type: 'state', state: { ...base, timeS: 13, buffering: true } });
    emit({ type: 'ended' });
    expect(video.ended).toBe(true);
    emit({ type: 'error', message: 'boom' });
    expect(video.error?.message).toBe('boom');
    expect(seen).toEqual(expect.arrayContaining(['loadedmetadata', 'canplay', 'timeupdate', 'pause', 'play', 'waiting', 'ended', 'error']));
  });

  it('sends control writes to mpv', async () => {
    const video = document.createElement('video');
    const { bridge, emit } = fakeBridge();
    attachNativeVideo(video, bridge);
    emit({ type: 'loaded' });
    const onSeeking = vi.fn();
    video.addEventListener('seeking', onSeeking);

    video.currentTime = 600;
    expect(bridge.seek).toHaveBeenCalledWith(600);
    expect(video.currentTime).toBe(600); // a seek shows at once, before mpv reports back
    expect(onSeeking).toHaveBeenCalled();
    emit({ type: 'state', state: { ...base, timeS: 5 } }); // stale report while seeking
    expect(video.currentTime).toBe(600);
    emit({ type: 'seeked' });
    emit({ type: 'state', state: { ...base, timeS: 600.2 } });
    expect(video.currentTime).toBe(600.2);

    video.volume = 0.4;
    expect(bridge.setVolume).toHaveBeenCalledWith(0.4);
    video.muted = true;
    expect(bridge.setMuted).toHaveBeenCalledWith(true);
    await video.play();
    expect(bridge.play).toHaveBeenCalled();
    video.pause();
    expect(bridge.pause).toHaveBeenCalled();
  });

  it('play() after the end starts again from the beginning', async () => {
    const video = document.createElement('video');
    const { bridge, emit } = fakeBridge();
    attachNativeVideo(video, bridge);
    emit({ type: 'ended' });
    await video.play();
    expect(bridge.seek).toHaveBeenCalledWith(0);
  });

  it('detach restores an ordinary element and stops mpv', () => {
    const video = document.createElement('video');
    const { bridge, emit, hasListener } = fakeBridge();
    const nv = attachNativeVideo(video, bridge);
    nv.showVideo();
    expect(document.documentElement.classList.contains('opex-native-video')).toBe(true);
    emit({ type: 'state', state: { ...base, timeS: 99 } });
    nv.detach();
    expect(hasListener()).toBe(false);
    expect(bridge.stop).toHaveBeenCalled();
    expect(Object.getOwnPropertyNames(video)).not.toContain('currentTime');
    expect(document.documentElement.classList.contains('opex-native-video')).toBe(false);
  });
});

const track = (p: Partial<TrackOption> & Pick<TrackOption, 'streamId'>): TrackOption => ({
  label: 'English',
  language: 'eng',
  codec: 'subrip',
  channels: null,
  isDefault: false,
  isForced: false,
  isSdh: false,
  external: false,
  imageBased: false,
  streamIndex: null,
  ...p,
});

function session(p: Partial<PlaybackSession>): PlaybackSession {
  return {
    sessionId: 'a'.repeat(32),
    streamType: 'direct',
    audioTracks: [track({ streamId: 1, codec: 'truehd', streamIndex: 1 }), track({ streamId: 2, codec: 'ac3', streamIndex: 3 })],
    subtitleTracks: [
      track({ streamId: 10, codec: 'hdmv_pgs_subtitle', imageBased: true, streamIndex: 6 }),
      track({ streamId: 11, codec: 'subrip', streamIndex: 4 }),
      track({ streamId: 12, codec: 'ass', external: true, streamIndex: null }),
    ],
    subtitles: [{ streamId: 12, label: 'English', language: 'en', vttUrl: '/api/stream/x/subs/12.vtt', assUrl: '/api/stream/x/subs/12.ass', forced: false, default: false }],
    selectedAudioId: 2,
    decision: { subtitle: { delivery: 'none', streamId: null, codec: null, streamIndex: null, external: false } },
    ...p,
  } as unknown as PlaybackSession;
}

describe('native track mapping', () => {
  it('direct play: embedded tracks by stream index (PGS included), external files by URL', () => {
    const s = session({});
    expect(nativeAudioIndex(s)).toBe(3);
    expect(nativeSubtitleFor(s, 10)).toEqual({ kind: 'embedded', streamIndex: 6 });
    expect(nativeSubtitleFor(s, 11)).toEqual({ kind: 'embedded', streamIndex: 4 });
    expect(nativeSubtitleFor(s, 12, 'http://127.0.0.1:8097')).toMatchObject({ kind: 'external', url: 'http://127.0.0.1:8097/api/stream/x/subs/12.ass' });
    expect(nativeSubtitleFor(s, null)).toEqual({ kind: 'off' });
  });

  it('HLS: text as WebVTT from the server, a burned-in image subtitle needs no overlay', () => {
    const hls = session({ streamType: 'hls', subtitles: [] });
    expect(nativeAudioIndex(hls)).toBeNull();
    expect(nativeSubtitleFor(hls, 11, 'http://h')).toMatchObject({ kind: 'external', url: `http://h/api/stream/${'a'.repeat(32)}/subs/11.vtt` });
    expect(nativeSubtitleFor(hls, 10)).toBeNull();
    const burned = session({ streamType: 'hls', decision: { subtitle: { delivery: 'burn', streamId: 10 } } as PlaybackSession['decision'] });
    expect(nativeSubtitleFor(burned, 10)).toEqual({ kind: 'off' });
  });

  it('maps the subtitle style', () => {
    expect(nativeSubtitleStyle({ size: 'large', position: 'raised', background: 0.5, font: 'sans', color: 'white', edge: 'auto', bold: false })).toEqual({
      scale: 1.25,
      position: 'raised',
      font: 'sans',
      color: 'white',
      background: 0.5,
      edge: 'auto',
      bold: false,
    });
    // The fine size and height sliders win over the presets.
    expect(nativeSubtitleStyle({ size: 'large', scale: 0.8, lift: 5, position: 'bottom', background: 0.75, font: 'serif', color: 'yellow', edge: 'outline', bold: true })).toMatchObject({
      scale: 0.8,
      lift: 5,
      font: 'serif',
      color: 'yellow',
      bold: true,
    });
  });
});

describe('bridge detection', () => {
  it('is absent in a browser, so the browser profile is used', () => {
    expect(getNativeBridge()).toBeNull();
    expect(getCapabilities().name).not.toBe(NATIVE_MPV_PROFILE.name);
  });
});
