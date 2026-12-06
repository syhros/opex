/**
 * Preload for the opex window (sandboxed, so self-contained: only `electron` may be required).
 * Exposes `window.opexNative` — the contract in packages/shared/src/native.ts.
 */
import type { DesktopUpdate, NativeLoadRequest, NativeMediaKey, NativePlayerEvent, NativePopOutAction, NativePopOutInfo, NativeSubtitle, NativeSubtitleStyle, NativeVideoRect, OpexNativeBridge, OpexUpdateBridge } from '@opex/shared';
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

const bridge: OpexNativeBridge = {
  version: 1,
  playerVersion: () => ipcRenderer.invoke('native:player-version') as Promise<string | null>,
  load: (req: NativeLoadRequest) => ipcRenderer.invoke('native:load', req) as Promise<void>,
  play: () => ipcRenderer.send('native:play'),
  pause: () => ipcRenderer.send('native:pause'),
  seek: (timeS: number) => ipcRenderer.send('native:seek', timeS),
  setVolume: (v: number) => ipcRenderer.send('native:volume', v),
  setMuted: (m: boolean) => ipcRenderer.send('native:mute', m),
  setAudioTrack: (i: number | null) => ipcRenderer.send('native:audio', i),
  setSubtitle: (s: NativeSubtitle) => ipcRenderer.send('native:subtitle', s),
  setSubtitleDelay: (s: number) => ipcRenderer.send('native:sub-delay', s),
  setSubtitleSpeed: (s: number) => ipcRenderer.send('native:sub-speed', s),
  setSubtitleStyle: (s: NativeSubtitleStyle) => ipcRenderer.send('native:sub-style', s),
  stop: () => ipcRenderer.invoke('native:stop') as Promise<void>,
  setVideoRect: (r: NativeVideoRect | null) => ipcRenderer.invoke('native:video-rect', r),
  popOut: (info: NativePopOutInfo | null) => ipcRenderer.send('native:pop-out', info),
  onPopOut(listener: (a: NativePopOutAction) => void) {
    const fn = (_e: IpcRendererEvent, a: NativePopOutAction) => listener(a);
    ipcRenderer.on('native:pop-out-action', fn);
    return () => void ipcRenderer.removeListener('native:pop-out-action', fn);
  },
  onEvent(listener: (e: NativePlayerEvent) => void) {
    const fn = (_e: IpcRendererEvent, ev: NativePlayerEvent) => listener(ev);
    ipcRenderer.on('native:event', fn);
    return () => void ipcRenderer.removeListener('native:event', fn);
  },
  onMediaKey(listener: (k: NativeMediaKey) => void) {
    const fn = (_e: IpcRendererEvent, k: NativeMediaKey) => listener(k);
    ipcRenderer.on('native:media-key', fn);
    return () => void ipcRenderer.removeListener('native:media-key', fn);
  },
};

contextBridge.exposeInMainWorld('opexNative', bridge);

// The Player updating itself: every page (the web app shows "Restart to update").
const update: OpexUpdateBridge = {
  status: () => ipcRenderer.invoke('update:status') as Promise<DesktopUpdate>,
  check: () => ipcRenderer.invoke('update:check') as Promise<DesktopUpdate>,
  install: () => ipcRenderer.invoke('update:install') as Promise<void>,
  onChange(listener) {
    const fn = (_e: IpcRendererEvent, u: DesktopUpdate) => listener(u);
    ipcRenderer.on('update:changed', fn);
    return () => void ipcRenderer.removeListener('update:changed', fn);
  },
};
contextBridge.exposeInMainWorld('opexUpdate', update);

// The app's own pages (connect / settings, loaded from file:) get the settings API.
if (location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('opexDesktop', {
    getConfig: () => ipcRenderer.invoke('desktop:get-config'),
    saveConfig: (patch: Record<string, unknown>) => ipcRenderer.invoke('desktop:save-config', patch),
    retry: () => ipcRenderer.invoke('desktop:retry'),
    openSettings: () => ipcRenderer.invoke('desktop:open-settings'),
  });
  // The pop-out player's window (assets/pip.html): its buttons, and what it shows.
  contextBridge.exposeInMainWorld('opexPip', {
    action: (a: 'toggle' | 'back' | 'close') => ipcRenderer.send('pip:action', a),
    onState(listener: (s: { title: string; playing: boolean; hover: boolean }) => void) {
      ipcRenderer.on('pip:state', (_e, s: { title: string; playing: boolean; hover: boolean }) => listener(s));
    },
  });
  // opex Server's settings window (assets/server.html); the main process checks the sender.
  contextBridge.exposeInMainWorld('opexServer', {
    get: () => ipcRenderer.invoke('server:get'),
    save: (patch: Record<string, unknown>) => ipcRenderer.invoke('server:save', patch),
    openData: () => ipcRenderer.invoke('server:open-data'),
    pickFolder: () => ipcRenderer.invoke('server:pick-folder'),
    checkFolder: (dir: string) => ipcRenderer.invoke('server:check-folder', dir),
  });
}

// Window chrome: mark the page (CSS makes the header a drag region and keeps clear of the
// caption buttons) and keep the caption button colour readable on the page's background.
function luminance(css: string): number | null {
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/.exec(css);
  if (!m) return null;
  if (m[4] !== undefined && Number(m[4]) < 0.5) return null;
  return (0.2126 * Number(m[1]) + 0.7152 * Number(m[2]) + 0.0722 * Number(m[3])) / 255;
}
let lastDark: boolean | null = null;
function syncChrome() {
  const lum = luminance(getComputedStyle(document.body).backgroundColor) ?? luminance(getComputedStyle(document.documentElement).backgroundColor);
  const dark = lum == null ? true : lum < 0.5;
  if (dark !== lastDark) {
    lastDark = dark;
    ipcRenderer.send('desktop:chrome', { dark });
  }
}
// ── Window controls and full screen ──
// opex draws its own minimise / maximise / close buttons (main.ts says why). They show while
// the cursor is near the top of the window (the main process tracks it) and in narrow windows,
// and never in full screen. html.opex-captions tells the page's CSS to move its top-right
// buttons down out of their way.
interface WindowState {
  maximized: boolean;
  fullScreen: boolean;
  captions: boolean;
  dark: boolean;
}
let winState: WindowState | null = null;
const fullScreenListeners = new Set<(on: boolean) => void>();

contextBridge.exposeInMainWorld('opexWindow', {
  toggleFullScreen: () => ipcRenderer.send('desktop:window', 'fullscreen'),
  leaveFullScreen: () => ipcRenderer.send('desktop:window', 'leave-fullscreen'),
  isFullScreen: () => winState?.fullScreen === true,
  onFullScreen(listener: (on: boolean) => void) {
    fullScreenListeners.add(listener);
    return () => void fullScreenListeners.delete(listener);
  },
});

const CAPTION_CSS = `
:host { position: fixed; top: 0; right: 0; z-index: 2147483646; display: block; pointer-events: none; }
.bar { display: flex; height: 32px; opacity: 0; transform: translateY(-100%); visibility: hidden;
  transition: opacity .15s ease, transform .15s ease, visibility 0s linear .15s; }
:host([data-shown]) .bar { pointer-events: auto; opacity: 1; transform: none; visibility: visible; transition: opacity .15s ease, transform .15s ease, visibility 0s; }
button { all: unset; -webkit-app-region: no-drag; width: 46px; height: 32px; display: grid; place-items: center;
  font: 10px 'Segoe Fluent Icons', 'Segoe MDL2 Assets'; color: var(--fg, #fff); cursor: default; }
button:hover { background: var(--hover, rgba(255,255,255,.12)); }
button:active { background: var(--press, rgba(255,255,255,.2)); }
button.close:hover { background: #c42b1c; color: #fff; }
button.close:active { background: #b22a1b; color: #fff; }
button:focus-visible { outline: 2px solid #3dd6c4; outline-offset: -2px; }
`;

let captionHost: HTMLElement | null = null;
let maxButton: HTMLButtonElement | null = null;

function mountCaptions() {
  if (captionHost) return;
  const host = document.createElement('opex-window-controls');
  const root = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = CAPTION_CSS;
  const bar = document.createElement('div');
  bar.className = 'bar';
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', 'Window');
  const make = (action: string, glyph: string, label: string, cls?: string) => {
    const b = document.createElement('button');
    b.textContent = glyph;
    b.title = label;
    b.setAttribute('aria-label', label);
    if (cls) b.className = cls;
    b.addEventListener('click', () => ipcRenderer.send('desktop:window', action));
    bar.appendChild(b);
    return b;
  };
  make('minimize', '\uE921', 'Minimise');
  maxButton = make('maximize', '\uE922', 'Maximise');
  make('close', '\uE8BB', 'Close', 'close');
  root.append(style, bar);
  document.documentElement.appendChild(host);
  captionHost = host;
}

function applyWindowState() {
  const s = winState;
  if (!s) return;
  mountCaptions();
  const narrow = window.innerWidth < 1024;
  const shown = !s.fullScreen && (s.captions || narrow);
  captionHost?.toggleAttribute('data-shown', shown);
  captionHost?.style.setProperty('--fg', s.dark ? '#ffffff' : '#111111');
  captionHost?.style.setProperty('--hover', s.dark ? 'rgba(255,255,255,.12)' : 'rgba(0,0,0,.08)');
  captionHost?.style.setProperty('--press', s.dark ? 'rgba(255,255,255,.2)' : 'rgba(0,0,0,.14)');
  if (maxButton) {
    maxButton.textContent = s.maximized ? '\uE923' : '\uE922';
    maxButton.title = s.maximized ? 'Restore' : 'Maximise';
    maxButton.setAttribute('aria-label', maxButton.title);
  }
  const html = document.documentElement;
  html.classList.toggle('opex-captions', shown && !narrow);
  html.classList.toggle('opex-fullscreen', s.fullScreen);
}

ipcRenderer.on('desktop:window-state', (_e: IpcRendererEvent, s: WindowState) => {
  const wasFull = winState?.fullScreen === true;
  winState = s;
  applyWindowState();
  if (s.fullScreen !== wasFull) for (const l of fullScreenListeners) l(s.fullScreen);
});
window.addEventListener('resize', applyWindowState);

window.addEventListener('DOMContentLoaded', () => {
  document.documentElement.classList.add('opex-desktop');
  // Only the main window gets window controls (null from anywhere else).
  void (ipcRenderer.invoke('desktop:window-state') as Promise<WindowState | null>).then((s) => {
    if (!s) return;
    winState = s;
    applyWindowState();
  });
  syncChrome();
  new MutationObserver(syncChrome).observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
});
