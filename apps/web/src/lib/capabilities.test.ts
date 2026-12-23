import { describe, expect, it } from 'vitest';
import { CODEC_PROBES, detectCapabilities, detectOfflineDevice, isIOSUserAgent, type ProbeEnv } from './capabilities';

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const IPAD_DESKTOP_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15';

function env(opts: { native?: string[]; mse?: string[] | null; hdr?: boolean; ua?: string; touch?: number }): ProbeEnv {
  const native = new Set(opts.native ?? []);
  const mse = opts.mse === null ? null : new Set(opts.mse ?? []);
  return {
    video: { canPlayType: (t: string) => (native.has(t) ? 'probably' : '') as CanPlayTypeResult },
    mediaSource: mse ? { isTypeSupported: (t: string) => mse.has(t) } : null,
    matchMedia: (q: string) => ({ matches: q === '(dynamic-range: high)' && !!opts.hdr }),
    userAgent: opts.ua ?? CHROME_UA,
    maxTouchPoints: opts.touch ?? 0,
  };
}

const P = CODEC_PROBES;

describe('what a device plays from a saved file', () => {
  it('asks about HEVC, 10-bit and HDR one at a time', () => {
    const ipad = { ua: IPAD_DESKTOP_UA, touch: 5 };
    const base = [P.h264, P.aac, P.ac3, P.eac3, P.alac];
    expect(detectOfflineDevice(env({ ...ipad, native: [...base, P.hevc, P.hevcMain10], hdr: true }))).toEqual({
      hevc: true, hevcTenBit: true, av1: false, hdr: true, fourK: true, audio: ['aac', 'ac3', 'eac3', 'alac'],
    });
    expect(detectOfflineDevice(env({ ...ipad, native: [...base, P.hevc, P.hevcMain10] }))).toMatchObject({ hevcTenBit: true, hdr: false });
    expect(detectOfflineDevice(env({ ...ipad, native: [...base, P.hevc], hdr: true }))).toMatchObject({ hevc: true, hevcTenBit: false, hdr: false });
    expect(detectOfflineDevice(env({ native: [P.h264, P.aac, P.hevcMain10], hdr: true }))).toMatchObject({ hevc: false, hevcTenBit: false, hdr: false });
  });

  it('doesn’t take what MediaSource decodes for what plays from a file', () => {
    const d = detectOfflineDevice(env({ native: [P.h264], mse: [P.hevc, P.hevcMain10, P.av1Main10, P.eac3] }));
    expect(d).toEqual({ hevc: false, hevcTenBit: false, av1: false, hdr: false, fourK: false, audio: ['aac'] });
  });
});

describe('detectCapabilities', () => {
  it('builds a Chrome-like profile from MSE probes (hls.js path)', () => {
    const p = detectCapabilities(
      env({
        native: [P.mp4, P.webm, P.h264, P.aac, P.mp3],
        mse: [P.h264, P.vp9, P.av1, P.aac, P.opus, P.opusWebm, P.flac, P.mp3mp4],
      }),
    );
    expect(p.name).toBe('chrome');
    expect(p.hlsNative).toBe(false);
    expect(p.mse).toBe(true);
    expect(p.videoCodecs).toEqual(['h264', 'av1', 'vp9']);
    expect(p.audioCodecs).toEqual(expect.arrayContaining(['aac', 'mp3', 'opus', 'flac']));
    expect(p.audioCodecs).not.toContain('ac3');
    expect(p.hlsAudioCodecs).toEqual(expect.arrayContaining(['aac', 'opus', 'flac', 'mp3']));
    expect(p.directContainers).toEqual(['mp4', 'webm']);
    expect(p.hdr).toBe(false);
    expect(p.subtitlesRequireHls).toBe(false);
    expect(p.maxHeight).toBe(2160);
  });

  it('builds an iOS Safari profile when the probes confirm it', () => {
    const p = detectCapabilities(
      env({
        ua: IPHONE_UA,
        mse: null,
        hdr: true,
        native: [P.hls, P.mp4, P.mov, P.h264, P.hevc, P.hevcMain10, P.aac, P.ac3, P.eac3, P.flac, P.alac, P.mp3, P.dolbyVision],
      }),
    );
    expect(p.name).toBe('ios-safari');
    expect(p.hlsNative).toBe(true);
    expect(p.mse).toBe(false);
    expect(p.videoCodecs).toEqual(['h264', 'hevc']);
    expect(p.hevcTenBit).toBe(true);
    expect(p.hdr).toBe(true);
    expect(p.dolbyVision).toBe(true);
    expect(p.hlsAudioCodecs).toEqual(expect.arrayContaining(['aac', 'ac3', 'eac3']));
    expect(p.directContainers).toEqual(['mp4', 'mov']);
    expect(p.subtitlesRequireHls).toBe(true);
    expect(p.maxAudioChannels).toBe(8);
  });

  it('never trusts the UA alone: an iPhone UA without HEVC support drops HEVC/HDR', () => {
    const p = detectCapabilities(env({ ua: IPHONE_UA, mse: null, hdr: true, native: [P.hls, P.mp4, P.h264, P.aac] }));
    expect(p.name).toBe('ios-safari');
    expect(p.videoCodecs).toEqual(['h264']);
    expect(p.hevcTenBit).toBe(false);
    expect(p.hdr).toBe(false); // HDR display but no 10-bit codec path
    expect(p.audioCodecs).toEqual(['aac']);
  });

  it('detects iPadOS that reports a desktop Mac UA via touch points', () => {
    expect(isIOSUserAgent(IPAD_DESKTOP_UA, 5)).toBe(true);
    expect(isIOSUserAgent(IPAD_DESKTOP_UA, 0)).toBe(false);
  });

  it('requires a 10-bit codec path for HDR', () => {
    const sdrOnly = detectCapabilities(env({ hdr: true, native: [P.mp4], mse: [P.h264, P.aac] }));
    expect(sdrOnly.hdr).toBe(false);
    const hevc10 = detectCapabilities(env({ hdr: true, native: [P.mp4], mse: [P.h264, P.hevc, P.hevcMain10, P.aac] }));
    expect(hevc10.hdr).toBe(true);
    expect(hevc10.hevcTenBit).toBe(true);
  });

  it('falls back to safe defaults when every probe is silent', () => {
    const p = detectCapabilities(env({ native: [], mse: null }));
    expect(p.videoCodecs).toEqual(['h264']);
    expect(p.audioCodecs).toEqual(['aac']);
    expect(p.hlsAudioCodecs).toEqual(['aac']);
    expect(p.directContainers).toEqual(['mp4']);
    expect(p.maxHeight).toBe(1080);
  });

  it('uses the hinted profile when there is no probe surface', () => {
    const p = detectCapabilities({ ...env({ ua: IPHONE_UA }), video: null });
    expect(p.name).toBe('ios-safari');
    expect(p.hlsNative).toBe(true);
  });

  it('survives probes that throw', () => {
    const p = detectCapabilities({
      video: {
        canPlayType: () => {
          throw new Error('boom');
        },
      },
      mediaSource: {
        isTypeSupported: () => {
          throw new Error('boom');
        },
      },
      matchMedia: null,
      userAgent: CHROME_UA,
      maxTouchPoints: 0,
    });
    expect(p.videoCodecs).toEqual(['h264']);
  });
});

describe('preferNativeHls', () => {
  it('uses Safari/iOS native HLS (fullscreen subtitles) but hls.js on Chrome, which plays HLS without subtitle renditions', async () => {
    const { preferNativeHls } = await import('./capabilities');
    expect(preferNativeHls(true, 'Apple Computer, Inc.', true)).toBe(true);
    expect(preferNativeHls(true, 'Google Inc.', true)).toBe(false);
    expect(preferNativeHls(true, 'Google Inc.', false)).toBe(true);
    expect(preferNativeHls(false, 'Apple Computer, Inc.', true)).toBe(false);
  });
});
