import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import type { NativeLoadRequest, NativePlayerState } from '@opex/shared';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, findMpv, normaliseServerUrl, parseConfig } from './config';
import { mpvArgs, splitLines, trackIdForStreamIndex, type Mpv, type MpvTrack } from './mpv';
import { applyProperty, INITIAL_STATE, PlayerController, subtitleStyleProps } from './player';
import { isLocalServer } from './server';
import { overlayEvent, usesOverlay, type OsdDims } from './subOverlay';
import { createVideoHost, framedRects } from './win32';

describe('mpv IPC', () => {
  it('splits the JSON line stream, keeping a partial line for the next chunk', () => {
    const a = splitLines('', '{"event":"seek"}\n{"request_id":1,"err');
    expect(a.lines).toEqual(['{"event":"seek"}']);
    const b = splitLines(a.rest, 'or":"success"}\n');
    expect(b.lines).toEqual(['{"request_id":1,"error":"success"}']);
    expect(b.rest).toBe('');
  });

  it('builds a command line that embeds mpv and leaves input to the page', () => {
    const args = mpvArgs({ mpvPath: 'mpv.exe', wid: 123456n, configDir: 'C:\\cfg', audioPassthrough: false }, '\\\\.\\pipe\\x');
    expect(args).toContain('--wid=123456');
    expect(args).toContain('--input-ipc-server=\\\\.\\pipe\\x');
    expect(args).toContain('--input-default-bindings=no');
    expect(args).toContain('--keep-open=yes');
    expect(args.some((a) => a.startsWith('--audio-spdif'))).toBe(false);
    expect(mpvArgs({ mpvPath: 'mpv.exe', wid: 1n, configDir: 'c', audioPassthrough: true }, 'p')).toContain('--audio-spdif=ac3,eac3,dts,dts-hd,truehd');
    expect(mpvArgs({ mpvPath: 'mpv.exe', wid: 1n, configDir: 'c', audioPassthrough: false, fontsDir: 'C:\fonts' }, 'p')).toEqual(expect.arrayContaining(['--sub-fonts-dir=C:\fonts', '--osd-fonts-dir=C:\fonts']));
  });

  it('maps ffprobe stream indexes to mpv track ids', () => {
    const tracks: MpvTrack[] = [
      { id: 1, type: 'video', 'ff-index': 0 },
      { id: 1, type: 'audio', 'ff-index': 1 },
      { id: 2, type: 'audio', 'ff-index': 3 },
      { id: 1, type: 'sub', 'ff-index': 4 },
      { id: 2, type: 'sub', 'ff-index': 6 },
      { id: 3, type: 'sub', external: true },
    ];
    expect(trackIdForStreamIndex(tracks, 'audio', 3)).toBe(2);
    expect(trackIdForStreamIndex(tracks, 'sub', 6)).toBe(2);
    expect(trackIdForStreamIndex(tracks, 'sub', 9)).toBeNull();
  });
});

describe('player state', () => {
  it('folds mpv properties into the bridge state', () => {
    let s = applyProperty(INITIAL_STATE, 'time-pos', 61.5);
    s = applyProperty(s, 'volume', 40);
    s = applyProperty(s, 'pause', false);
    s = applyProperty(s, 'paused-for-cache', true);
    s = applyProperty(s, 'video-params', { w: 3840, h: 2160 });
    s = applyProperty(s, 'hwdec-current', 'no');
    s = applyProperty(s, 'time-pos', null); // mpv sends null while idle: keep the last time
    expect(s).toMatchObject({ timeS: 61.5, volume: 0.4, paused: false, buffering: true, width: 3840, height: 2160, hwdec: null });
  });

  it('reports playing after a load even though mpv was never paused', async () => {
    // Like mpv's observe_property: a property event only when the value actually changes.
    const props: Record<string, unknown> = { pause: false, 'track-list': [] };
    const fake = new EventEmitter() as EventEmitter & { set: Mpv['set']; get: Mpv['get']; command: Mpv['command'] };
    fake.set = async (name, value) => {
      if (props[name] !== value) {
        props[name] = value;
        fake.emit('property', name, value);
      }
    };
    fake.get = async (name) => props[name];
    fake.command = async () => undefined;
    const states: NativePlayerState[] = [];
    const ctl = new PlayerController(fake as unknown as Mpv, (e) => {
      if (e.type === 'state') states.push(e.state);
    });
    await ctl.load({ url: 'http://x/a.mkv', startS: 0, subtitle: { kind: 'off' } } as NativeLoadRequest);
    expect(states.at(-1)?.paused).toBe(false);
    fake.emit('event', 'file-loaded', {});
    await new Promise((r) => setTimeout(r, 0));
    expect(ctl.snapshot()).toMatchObject({ paused: false, loaded: true });
    await fake.set('pause', true);
    expect(ctl.snapshot().paused).toBe(true);
  });

  it('positions subtitles like the web player', () => {
    expect(subtitleStyleProps({ scale: 1.25, position: 'raised' })).toMatchObject({ 'sub-scale': 1.25, 'sub-pos': 88 });
    expect(subtitleStyleProps({ scale: 1, position: 'top' })).toMatchObject({ 'sub-align-y': 'top' });
    // The height slider, and the browser's look for plain-text subtitles.
    expect(subtitleStyleProps({ scale: 0.8, position: 'bottom', lift: 5, font: 'serif', color: 'yellow', background: 0.75, edge: 'auto', bold: true })).toEqual({
      'sub-scale': 0.8,
      'sub-pos': 95,
      'sub-align-y': 'bottom',
      'sub-font': 'Georgia',
      'sub-color': '#FFE14D',
      'sub-bold': 'yes',
      'sub-border-style': 'background-box',
      'sub-back-color': '#BF000000',
      'sub-shadow-offset': 0,
      'sub-outline-color': '#FF000000',
      'sub-outline-size': 0.5,
    });
    // No background: no box, and "auto" falls back to a shadow; "outline" is a real outline.
    expect(subtitleStyleProps({ scale: 1, position: 'bottom', background: 0, edge: 'auto' })).toMatchObject({ 'sub-border-style': 'outline-and-shadow', 'sub-shadow-offset': 2, 'sub-outline-size': 0 });
    expect(subtitleStyleProps({ scale: 1, position: 'bottom', background: 0, edge: 'outline' })).toMatchObject({ 'sub-outline-size': 2, 'sub-shadow-offset': 0 });
  });
});

describe('subtitle overlay', () => {
  const style = { scale: 1, position: 'bottom' as const, background: 0.5, edge: 'auto' as const };
  // 1440p window, 2.39:1 film: black bars above and below the picture.
  const d: OsdDims = { w: 2560, h: 1440, mt: 184, mb: 184, ml: 0, mr: 0 };
  const tag = (ev: string, name: string) => ev.match(new RegExp(`\\\\${name}([^\\\\}]*)`))?.[1];

  it('draws plain-text tracks with a box, and leaves the rest to mpv', () => {
    expect(usesOverlay(style, 'subrip')).toBe(true);
    expect(usesOverlay(style, 'webvtt')).toBe(true);
    expect(usesOverlay(style, 'ass')).toBe(false);
    expect(usesOverlay(style, 'hdmv_pgs_subtitle')).toBe(false);
    expect(usesOverlay({ ...style, background: 0 }, 'subrip')).toBe(false);
    expect(usesOverlay(null, 'subrip')).toBe(false);
    expect(usesOverlay(style, undefined)).toBe(false);
  });

  it('pads the box either side, but only just above and below', () => {
    const ev = overlayEvent('I mean, if ever\nI’ve been to one.', style, d);
    // 10 px either side and 0.5 px above and below at 720p, doubled at 1440p.
    expect(tag(ev, 'xbord')).toBe('20');
    expect(tag(ev, 'ybord')).toBe('1');
    expect(tag(ev, '3a')).toBe('&HFF&');
    expect(tag(ev, '4a')).toBe('&H80&');
    expect(ev.endsWith('}I mean, if ever\\NI’ve been to one.')).toBe(true);
  });

  it('sits where mpv puts subtitles: above the bottom of the picture, raised by the lift', () => {
    expect(tag(overlayEvent('Hi', style, d), 'pos')).toBe('(1280,1188)');
    expect(tag(overlayEvent('Hi', style, d), 'an')).toBe('2');
    const raised = tag(overlayEvent('Hi', { ...style, lift: 20 }, d), 'pos');
    expect(Number(raised!.split(',')[1]!.replace(')', ''))).toBeLessThan(1188);
    expect(tag(overlayEvent('Hi', { ...style, position: 'top' }, d), 'an')).toBe('8');
    expect(tag(overlayEvent('{\\an8}Sign', style, d), 'an')).toBe('8');
    expect(tag(overlayEvent('Hi', { ...style, scale: 1.5 }, d), 'fs')).toBe('114');
    expect(overlayEvent('Hi', { ...style, font: 'serif', color: 'yellow', bold: true }, d)).toMatch(/\\fnGeorgia.*\\b1\\1c&H4DE1FF&/);
  });

  it('shows nothing for an empty line', () => {
    expect(overlayEvent('', style, d)).toBe('');
    expect(overlayEvent('{\\i1}{\\i0}', style, d)).toBe('');
    expect(overlayEvent('Hi', style, { ...d, w: 0, h: 0 })).toBe('');
  });

  it('hides mpv’s own rendering while it draws, and clears when the line ends', async () => {
    const calls: unknown[][] = [];
    const mpv = Object.assign(new EventEmitter(), {
      set: async (k: string, v: unknown) => void calls.push(['set', k, v]),
      get: async () => undefined,
      command: async (...a: unknown[]) => void calls.push(a),
    });
    const p = new PlayerController(mpv as unknown as Mpv, () => undefined);
    await p.setSubtitleStyle(style);
    mpv.emit('property', 'osd-dimensions', d);
    mpv.emit('property', 'track-list', [{ id: 1, type: 'sub', selected: true, codec: 'subrip' }]);
    expect(calls).toContainEqual(['set', 'sub-visibility', false]);
    mpv.emit('property', 'sub-text/ass', 'Hello');
    const overlays = () => calls.filter((c) => c[0] === 'osd-overlay');
    expect(overlays().at(-1)?.[2]).toBe('ass-events');
    expect(String(overlays().at(-1)?.[3])).toMatch(/\}Hello$/);
    mpv.emit('property', 'sub-text/ass', '');
    expect(overlays().at(-1)?.[2]).toBe('none');
    // An ASS track: mpv draws it.
    mpv.emit('property', 'track-list', [{ id: 2, type: 'sub', selected: true, codec: 'ass' }]);
    expect(calls.at(-1)).toEqual(['set', 'sub-visibility', true]);
  });
});

describe('video host window', () => {
  // A child of the main window, under Chromium's layer, so window capture (Discord) of the
  // main window sees mpv's picture. Windows only. The "main window" here is a plain popup,
  // shown off screen, with a sibling standing in for Chromium's layer.
  it.runIf(process.platform === 'win32')('lives inside its parent, at the bottom, and goes back there', async () => {
    const koffi = (await import('koffi')).default;
    const u = koffi.load('user32.dll');
    const CreateWindowExW = u.func(
      'intptr_t __stdcall CreateWindowExW(uint32_t ex, const char16_t *cls, const char16_t *name, uint32_t style, int x, int y, int w, int h, intptr_t parent, intptr_t menu, intptr_t inst, intptr_t param)',
    );
    const SetWindowPos = u.func('bool __stdcall SetWindowPos(intptr_t h, intptr_t after, int x, int y, int w, int hh, uint32_t flags)');
    const GetWindow = u.func('intptr_t __stdcall GetWindow(intptr_t h, uint32_t cmd)');
    const GetParent = u.func('intptr_t __stdcall GetParent(intptr_t h)');
    const DestroyWindow = u.func('bool __stdcall DestroyWindow(intptr_t hwnd)');
    // WS_POPUP|WS_VISIBLE with WS_EX_NOACTIVATE|WS_EX_TOOLWINDOW, far off screen.
    const parent = BigInt(CreateWindowExW(0x08000080, 'STATIC', 'opex host test', 0x90000000, -6000, -6000, 320, 180, 0, 0, 0, 0) as number | bigint);
    expect(parent).toBeGreaterThan(0n);
    const host = createVideoHost(parent);
    try {
      expect(host).not.toBeNull();
      if (!host) return;
      // mpv draws in host.hwnd, inside a black frame that is the parent's child.
      const frame = BigInt(GetParent(host.hwnd) as number | bigint);
      expect(frame).not.toBe(0n);
      expect(BigInt(GetParent(frame) as number | bigint)).toBe(parent);
      expect(host.visible()).toBe(false);
      host.place({ x: 0, y: 0, width: 320, height: 180 }, false);
      expect(host.visible()).toBe(false);
      host.place({ x: 160, y: 90, width: 160, height: 90 }, true, 20, { width: 320, height: 180 });
      expect(host.visible()).toBe(true);
      expect(host.settle()).toBe(true);
      // Chromium's layer arriving under the video (WS_CHILD|WS_VISIBLE, HWND_BOTTOM).
      const layer = BigInt(CreateWindowExW(0, 'STATIC', '', 0x50000000, 0, 0, 320, 180, parent, 0, 0, 0) as number | bigint);
      SetWindowPos(layer, 1, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
      expect(BigInt(GetWindow(frame, 2) as number | bigint)).toBe(layer);
      expect(host.settle()).toBe(false);
      expect(BigInt(GetWindow(frame, 2) as number | bigint)).toBe(0n);
      expect(host.settle()).toBe(true);
      host.hide();
      expect(host.visible()).toBe(false);
      host.destroy();
      expect(host.visible()).toBe(false);
    } finally {
      host?.destroy();
      DestroyWindow(parent);
    }
  });
});

describe('video frame', () => {
  it('puts black round the picture, inside the window', () => {
    expect(framedRects({ x: 100, y: 80, width: 160, height: 90 }, 20, { width: 800, height: 600 })).toEqual({
      outer: { x: 80, y: 60, width: 200, height: 130 },
      inner: { x: 20, y: 20, width: 160, height: 90 },
    });
    // In a corner: the frame stops at the window's edge, the picture stays where it is.
    expect(framedRects({ x: 5, y: 500, width: 160, height: 90 }, 20, { width: 800, height: 600 })).toEqual({
      outer: { x: 0, y: 480, width: 185, height: 120 },
      inner: { x: 5, y: 20, width: 160, height: 90 },
    });
    // Full size: no frame.
    expect(framedRects({ x: 0, y: 0, width: 800, height: 600 }, 0)).toEqual({
      outer: { x: 0, y: 0, width: 800, height: 600 },
      inner: { x: 0, y: 0, width: 800, height: 600 },
    });
  });
});

describe('config', () => {
  it('normalises server addresses', () => {
    expect(normaliseServerUrl('127.0.0.1:6739/')).toBe('http://127.0.0.1:6739');
    expect(normaliseServerUrl(' https://box.tailnet.ts.net/home ')).toBe('https://box.tailnet.ts.net');
    expect(() => normaliseServerUrl('ftp://x')).toThrow();
  });

  it('fills defaults and survives junk', () => {
    expect(parseConfig(null)).toEqual(DEFAULT_CONFIG);
    expect(parseConfig({ serverUrl: '::bad::', closeToTray: false })).toMatchObject({ serverUrl: DEFAULT_CONFIG.serverUrl, closeToTray: false });
  });

  it('finds mpv: configured path, then bundled, then PATH', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opex-mpv-'));
    const bundled = path.join(dir, 'bundled');
    const onPath = path.join(dir, 'path');
    fs.mkdirSync(bundled);
    fs.mkdirSync(onPath);
    fs.writeFileSync(path.join(onPath, 'mpv.exe'), '');
    expect(findMpv('', [bundled], onPath)).toBe(path.join(onPath, 'mpv.exe'));
    fs.writeFileSync(path.join(bundled, 'mpv.exe'), '');
    expect(findMpv('', [bundled], onPath)).toBe(path.join(bundled, 'mpv.exe'));
    expect(findMpv(path.join(dir, 'missing.exe'), [], '')).toBeNull();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('only starts a server on this PC', () => {
    expect(isLocalServer('http://127.0.0.1:6739')).toBe(true);
    expect(isLocalServer('http://localhost:6739')).toBe(true);
    expect(isLocalServer('https://box.tailnet.ts.net')).toBe(false);
  });
});
