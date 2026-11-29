/**
 * The Win32 calls Electron doesn't offer, for the window mpv draws into (Windows only;
 * elsewhere each does nothing):
 *   - createVideoHost: mpv's window inside the main window, under the page (see below);
 *   - keepMpvOnTop: for the fallback, a separate BaseWindow, hide Chromium's children over mpv;
 *   - setSquareCorners: square Windows 11 corners on full screen.
 */
import type Koffi from 'koffi';

type Hwnd = bigint;

interface User32 {
  enumChildren(parent: Hwnd): Hwnd[];
  className(h: Hwnd): string;
  hide(h: Hwnd): void;
}

let user32: User32 | null | undefined;

function load(): User32 | null {
  if (user32 !== undefined) return user32;
  user32 = null;
  if (process.platform !== 'win32') return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const koffi = require('koffi') as typeof Koffi;
    const lib = koffi.load('user32.dll');
    const EnumProc = koffi.proto('bool __stdcall EnumChildProc(intptr_t hwnd, intptr_t lParam)');
    const EnumChildWindows = lib.func('bool __stdcall EnumChildWindows(intptr_t parent, EnumChildProc *cb, intptr_t lParam)');
    const GetClassNameW = lib.func('int __stdcall GetClassNameW(intptr_t hwnd, _Out_ uint8_t *buf, int max)');
    const ShowWindow = lib.func('bool __stdcall ShowWindow(intptr_t hwnd, int cmd)');
    user32 = {
      enumChildren(parent) {
        const out: Hwnd[] = [];
        const cb = koffi.register((h: number | bigint) => {
          out.push(BigInt(h));
          return true;
        }, koffi.pointer(EnumProc));
        try {
          EnumChildWindows(parent, cb, 0);
        } finally {
          koffi.unregister(cb);
        }
        return out;
      },
      className(h) {
        const buf = Buffer.alloc(512);
        const n = GetClassNameW(h, buf, 256) as number;
        return buf.toString('utf16le', 0, n * 2);
      },
      hide(h) {
        ShowWindow(h, 0);
      },
    };
  } catch {
    user32 = null;
  }
  return user32;
}

type DwmSet = (hwnd: Hwnd, attr: number, value: Buffer, size: number) => number;
let dwmSet: DwmSet | null | undefined;

function loadDwm(): DwmSet | null {
  if (dwmSet !== undefined) return dwmSet;
  dwmSet = null;
  if (process.platform !== 'win32') return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const koffi = require('koffi') as typeof Koffi;
    const lib = koffi.load('dwmapi.dll');
    dwmSet = lib.func('int __stdcall DwmSetWindowAttribute(intptr_t hwnd, uint32_t attr, const void *value, uint32_t size)') as DwmSet;
  } catch {
    dwmSet = null;
  }
  return dwmSet;
}

const DWMWA_WINDOW_CORNER_PREFERENCE = 33;
const DWMWCP_DEFAULT = 0;
const DWMWCP_DONOTROUND = 1;

/**
 * Windows 11 rounds every top-level window's corners, full-screen-sized or not. A window
 * that fills the screen (full screen) or sits inside the page (the mini player's video) wants
 * square ones. Does nothing before Windows 11 or off Windows.
 */
export function setSquareCorners(hwnd: Hwnd, square: boolean): void {
  const set = loadDwm();
  if (!set) return;
  const v = Buffer.alloc(4);
  v.writeUInt32LE(square ? DWMWCP_DONOTROUND : DWMWCP_DEFAULT, 0);
  try {
    set(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, v, 4);
  } catch {
    /* older Windows */
  }
}

/** The HWND in an Electron native window handle buffer. */
export function hwndOf(handle: Buffer): Hwnd {
  return handle.length >= 8 ? handle.readBigUInt64LE(0) : BigInt(handle.readUInt32LE(0));
}

/**
 * Hide every child of `parent` except mpv's. Returns true once mpv's window is there (so the
 * caller can stop retrying), false while mpv hasn't made it yet or on other platforms.
 */
export function keepMpvOnTop(parent: Hwnd): boolean {
  const u = load();
  if (!u) return false;
  const kids = u.enumChildren(parent);
  const classes = kids.map((h) => u.className(h));
  if (!classes.includes('mpv')) return false;
  kids.forEach((h, i) => {
    if (classes[i] !== 'mpv') u.hide(h);
  });
  return true;
}

/**
 * The window mpv draws into on Windows: a plain child window inside the main window, at the
 * bottom of its children, under Chromium's own layer.
 *
 * Why inside: window capture (Discord, OBS, a browser's "share a window") takes one window.
 * With mpv in a separate window behind the transparent main one, sharing "opex" showed the
 * controls over black, and Discord doesn't list helper windows at all. As a child of the main
 * window, mpv's picture is part of "opex" itself, and it still shows through the page where
 * the page is transparent: Chromium's layer ("Intermediate D3D Window") is a transparent
 * child above it, and Chromium's input window stays on top, so clicks still reach the page.
 *
 * Chromium makes its layer late and puts it at the bottom, which would cover the controls with
 * the video, so the host is pushed back under it whenever anything ends up below it (settle).
 *
 * Two windows: a black frame, and inside it the window mpv draws in. The frame can reach past
 * the picture (`pad`): while the mini player is dragged, the page's hole and the picture move a
 * frame or two apart, and the gap shows black instead of the desktop behind the app.
 */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface VideoHost {
  /** The window mpv draws in (its --wid). */
  readonly hwnd: Hwnd;
  /**
   * Put the picture at `rect` inside the parent (physical pixels, from the parent's top left),
   * with black `pad` pixels round it, kept inside `bounds` (the parent's size); `show` shows it.
   */
  place(rect: Rect, show: boolean, pad?: number, bounds?: { width: number; height: number }): void;
  /** Back to the bottom of the parent's children if anything is below it. True if it was already there. */
  settle(): boolean;
  /** Into another window (the pop-out player, and back); place it again afterwards. */
  moveInto(parent: Hwnd): void;
  hide(): void;
  visible(): boolean;
  destroy(): void;
}

interface HostApi {
  create(parent: Hwnd, visible: boolean): Hwnd;
  pos(h: Hwnd, after: Hwnd, x: number, y: number, w: number, hh: number, flags: number): void;
  below(h: Hwnd): Hwnd;
  show(h: Hwnd, cmd: number): void;
  visible(h: Hwnd): boolean;
  destroy(h: Hwnd): void;
  setParent(h: Hwnd, parent: Hwnd): void;
}

let hostApi: HostApi | null | undefined;

function loadHostApi(): HostApi | null {
  if (hostApi !== undefined) return hostApi;
  hostApi = null;
  if (process.platform !== 'win32') return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const koffi = require('koffi') as typeof Koffi;
    const lib = koffi.load('user32.dll');
    const CreateWindowExW = lib.func(
      'intptr_t __stdcall CreateWindowExW(uint32_t ex, const char16_t *cls, const char16_t *name, uint32_t style, int x, int y, int w, int h, intptr_t parent, intptr_t menu, intptr_t inst, intptr_t param)',
    );
    const SetWindowPos = lib.func('bool __stdcall SetWindowPos(intptr_t h, intptr_t after, int x, int y, int w, int hh, uint32_t flags)');
    const GetWindow = lib.func('intptr_t __stdcall GetWindow(intptr_t h, uint32_t cmd)');
    const ShowWindow = lib.func('bool __stdcall ShowWindow(intptr_t hwnd, int cmd)');
    const IsWindowVisible = lib.func('bool __stdcall IsWindowVisible(intptr_t hwnd)');
    const DestroyWindow = lib.func('bool __stdcall DestroyWindow(intptr_t hwnd)');
    const SetParent = lib.func('intptr_t __stdcall SetParent(intptr_t child, intptr_t parent)');
    hostApi = {
      create: (parent, visible) =>
        BigInt(CreateWindowExW(0, 'STATIC', 'opex video', WS_CHILD | (visible ? WS_VISIBLE : 0) | WS_CLIPSIBLINGS | WS_CLIPCHILDREN | SS_BLACKRECT, 0, 0, 1, 1, parent, 0, 0, 0) as number | bigint),
      pos: (h, after, x, y, w, hh, flags) => void SetWindowPos(h, after, x, y, w, hh, flags),
      below: (h) => BigInt(GetWindow(h, GW_HWNDNEXT) as number | bigint),
      show: (h, cmd) => void ShowWindow(h, cmd),
      visible: (h) => Boolean(IsWindowVisible(h)),
      destroy: (h) => void DestroyWindow(h),
      setParent: (h, parent) => void SetParent(h, parent),
    };
  } catch {
    hostApi = null;
  }
  return hostApi;
}

const WS_CHILD = 0x40000000;
const WS_VISIBLE = 0x10000000;
const WS_CLIPSIBLINGS = 0x04000000;
const WS_CLIPCHILDREN = 0x02000000;
/** The static control fills itself black until mpv draws. */
const SS_BLACKRECT = 0x0004;
const HWND_BOTTOM = 1n;
const GW_HWNDNEXT = 2;
const SWP_NOSIZE = 0x0001;
const SWP_NOMOVE = 0x0002;
const SWP_NOZORDER = 0x0004;
const SWP_NOACTIVATE = 0x0010;
const SWP_SHOWWINDOW = 0x0040;
const SW_HIDE = 0;

/** A new, hidden video host inside `parent`, or null off Windows (or if Win32 can't load). */
export function createVideoHost(parent: Hwnd): VideoHost | null {
  const api = loadHostApi();
  if (!api || !parent) return null;
  const frame = api.create(parent, false);
  if (!frame) return null;
  const hwnd = api.create(frame, true);
  if (!hwnd) {
    api.destroy(frame);
    return null;
  }
  let alive = true;
  return {
    hwnd,
    place(r, show, pad = 0, bounds) {
      if (!alive) return;
      const { outer, inner } = framedRects(r, pad, bounds);
      api.pos(frame, HWND_BOTTOM, outer.x, outer.y, outer.width, outer.height, SWP_NOACTIVATE | (show ? SWP_SHOWWINDOW : 0));
      api.pos(hwnd, 0n, inner.x, inner.y, inner.width, inner.height, SWP_NOACTIVATE | SWP_NOZORDER);
    },
    settle() {
      if (!alive) return true;
      if (!api.below(frame)) return true;
      api.pos(frame, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
      return false;
    },
    moveInto(parent) {
      if (alive && parent) api.setParent(frame, parent);
    },
    hide() {
      if (alive) api.show(frame, SW_HIDE);
    },
    visible() {
      return alive && api.visible(frame);
    },
    destroy() {
      if (!alive) return;
      alive = false;
      api.destroy(frame); // and mpv's window inside it
    },
  };
}

/**
 * The black frame round the picture (`pad` each side, cut to `bounds`) and the picture inside
 * it, relative to the frame. Whole pixels; never smaller than 1×1.
 */
export function framedRects(r: Rect, pad: number, bounds?: { width: number; height: number }): { outer: Rect; inner: Rect } {
  const x = Math.round(r.x);
  const y = Math.round(r.y);
  const w = Math.max(1, Math.round(r.width));
  const h = Math.max(1, Math.round(r.height));
  const p = Math.max(0, Math.round(pad));
  let left = x - p;
  let top = y - p;
  let right = x + w + p;
  let bottom = y + h + p;
  if (bounds) {
    left = Math.max(left, Math.min(x, 0));
    top = Math.max(top, Math.min(y, 0));
    right = Math.min(right, Math.max(x + w, Math.round(bounds.width)));
    bottom = Math.min(bottom, Math.max(y + h, Math.round(bounds.height)));
  }
  return {
    outer: { x: left, y: top, width: right - left, height: bottom - top },
    inner: { x: x - left, y: y - top, width: w, height: h },
  };
}
