/**
 * opex desktop: the opex web UI in a transparent window, with mpv drawing the video in a
 * window underneath it. The page's own React controls sit on top of the picture.
 *
 *   ┌ main window (transparent, frameless, native caption buttons) ─ web UI / player controls
 *   └ video window (opaque, behind, same bounds, shown only while playing) ─ mpv --wid
 *     (on Windows a child window inside the main one instead, so window capture of "opex"
 *     shows the picture: win32.ts)
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import {
  app,
  BaseWindow,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  shell,
  Tray,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from 'electron';
import type { NativeLoadRequest, NativeMediaKey, NativePlayerEvent, NativePopOutAction, NativePopOutInfo, NativeSubtitle, NativeSubtitleStyle, NativeVideoRect } from '@opex/shared';
import { ConfigStore, findMpv, normaliseServerUrl, type DesktopConfig } from './config';
import { Mpv } from './mpv';
import { PlayerController } from './player';
import { createVideoHost, hwndOf, keepMpvOnTop, setSquareCorners, type VideoHost } from './win32';
import { isLocalServer, launchServerTray, serverHealthy, waitForServer } from './server';
import { loadServerSettings } from './server-host';
import { DesktopUpdater } from './updater';

const DEV = process.argv.includes('--dev') || !app.isPackaged;
const START_HIDDEN = process.argv.includes('--hidden');
/** --server=<url>: use another server for this run without changing the saved setting. */
const SERVER_ARG = process.argv.find((a) => a.startsWith('--server='))?.slice('--server='.length);
const ASSETS = path.join(__dirname, '..', 'assets');
const CAPTION_HEIGHT = 36;

// Development builds can use their own profile, so they never share settings (or the
// single-instance lock) with an installed opex.
if (DEV && process.env.OPEX_USER_DATA) app.setPath('userData', process.env.OPEX_USER_DATA);
// --quit (the installer, before replacing the files): close the running Player, or do nothing.
// A second copy (opex.exe run again, or the installer's --quit) has handed its arguments to the
// running Player by now, and ends without running anything below: left to start up, it found
// the server already stopped by the installer, started a new server tray, and the old tray
// answered that by opening opex in the browser.
const QUIT_ONLY = process.argv.includes('--quit');
const RUNS = app.requestSingleInstanceLock() && !QUIT_ONLY;
if (!RUNS) app.exit(0);
app.setAppUserModelId('com.opex.desktop');

const config = new ConfigStore(path.join(app.getPath('userData'), 'settings.json'));
let mainWin: BrowserWindow | null = null;

/** Setup opens the Player again after an update when it finds this (see installer/Setup.cs). */
const REOPEN_NOTE = path.join(app.getPath('appData'), 'opex', 'reopen-player');
function leaveReopenNote() {
  try {
    fs.mkdirSync(path.dirname(REOPEN_NOTE), { recursive: true });
    fs.writeFileSync(REOPEN_NOTE, new Date().toISOString());
  } catch {
    /* only means the Player stays closed after the update */
  }
}

// The Player updating itself (installed Windows copies; OPEX_UPDATE_API points a dev build at a test server).
const UPDATES_ON = process.platform === 'win32' && (app.isPackaged || !!process.env.OPEX_UPDATE_API);
const updater = new DesktopUpdater({
  current: app.getVersion(),
  dir: path.join(app.getPath('userData'), 'updates'),
  reopenNote: REOPEN_NOTE,
  localServerRunning: async () => {
    const s = loadServerSettings(path.join(app.getPath('appData'), 'opex', 'tray', 'server-settings.json'));
    return serverHealthy(`http://127.0.0.1:${s.port}`, 1500);
  },
  onChange: (u) => {
    if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('update:changed', u);
  },
});
let videoWin: VideoSurface | null = null;
let settingsWin: BrowserWindow | null = null;
let tray: Tray | null = null;
let mpv: Mpv | null = null;
let player: PlayerController | null = null;
let playing = false;
let quitting = false;
let darkChrome = true;

// ── mpv ──────────────────────────────────────────────────────────────────

function mpvSearchDirs(): string[] {
  return [path.join(process.resourcesPath, 'mpv'), path.join(__dirname, '..', 'vendor', 'mpv')];
}

/** The subtitle fonts (assets/fonts, packed as resources/fonts). */
function subtitleFontsDir(): string | undefined {
  return [path.join(process.resourcesPath, 'fonts'), path.join(__dirname, '..', 'assets', 'fonts')].find((d) => fs.existsSync(d));
}

function mpvExe(): string | null {
  return findMpv(config.get().mpvPath, mpvSearchDirs());
}

function mpvVersion(exe: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(exe, ['--version'], { windowsHide: true, timeout: 5000 }, (err, stdout) => {
      if (err) return resolve(null);
      resolve(/^mpv\s+\S+/m.exec(stdout)?.[0] ?? null);
    });
  });
}

async function ensurePlayer(): Promise<PlayerController> {
  if (player && mpv?.running) return player;
  const exe = mpvExe();
  if (!exe) throw new Error('mpv.exe wasn’t found. Set its path in opex Settings (tray menu), or put mpv in vendor/mpv.');
  const wid = ensureVideoWindow().hwnd;
  mpv = new Mpv({
    mpvPath: exe,
    wid,
    configDir: path.join(app.getPath('userData'), 'mpv'),
    audioPassthrough: config.get().audioPassthrough,
    fontsDir: subtitleFontsDir(),
    logFile: DEV ? path.join(app.getPath('userData'), 'mpv.log') : undefined,
  });
  const m = mpv;
  m.on('exit', () => {
    if (mpv === m) {
      mpv = null;
      player = null;
      if (playing) sendToPage('native:event', { type: 'error', message: 'mpv stopped unexpectedly' } satisfies NativePlayerEvent);
      if (pipWin) {
        closePip();
        sendToPage('native:pop-out-action', 'back' satisfies NativePopOutAction);
      }
      setPlaying(false);
    }
  });
  player = new PlayerController(m, (e) => sendToPage('native:event', e));
  await m.start();
  uncoverVideo();
  return player;
}

/** Settle the video surface once mpv is up (see VideoSurface.settle). */
function uncoverVideo(tries = 50) {
  if (!videoWin) return;
  if (videoWin.settle() || tries <= 1) return;
  setTimeout(() => uncoverVideo(tries - 1), 100);
}

// ── windows ──────────────────────────────────────────────────────────────

function sendToPage(channel: string, payload: unknown) {
  if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send(channel, payload);
}

// ── window controls ──────────────────────────────────────────────────────
// Minimise / maximise / close are drawn by the page (preload.ts), not Windows' caption overlay,
// so they can stay hidden until the cursor comes near the top of the window. The cursor is
// polled here because the page gets no mouse events over its drag region (the header).

let captionsShown = false;
let restoreBounds: Electron.Rectangle | null = null;
let lastWindowState = '';

/** Transparent frameless windows don't always report isMaximized() on Windows. */
function isMaximised(): boolean {
  if (!mainWin || mainWin.isDestroyed()) return false;
  if (mainWin.isMaximized()) return true;
  const b = mainWin.getBounds();
  const a = screen.getDisplayMatching(b).workArea;
  return b.x === a.x && b.y === a.y && b.width === a.width && b.height === a.height;
}

// Transparent frameless windows report isFullScreen() false even while full screen (Electron
// on Windows), so a toggle would only ever enter it. The state is kept here from the window's
// own enter/leave events instead.
let fullScreen = false;

function isFullScreen(): boolean {
  return !!mainWin && !mainWin.isDestroyed() && (fullScreen || mainWin.isFullScreen());
}

function setFullScreen(on: boolean) {
  if (!mainWin || mainWin.isDestroyed()) return;
  fullScreen = on;
  fitFullScreen(on);
  mainWin.setFullScreen(on);
  setTimeout(sendWindowState, 60);
}

/**
 * A transparent frameless window that goes full screen keeps its resize edges and Windows
 * 11's rounded corners (on it and on the video window behind it), so the picture showed
 * round corners and the window could still be dragged smaller. Square them off and lock the
 * size while full screen.
 */
function fitFullScreen(on: boolean) {
  if (!mainWin || mainWin.isDestroyed()) return;
  mainWin.setResizable(!on);
  setSquareCorners(hwndOf(mainWin.getNativeWindowHandle()), on);
  videoWin?.square(on || videoRect !== null);
}

function windowState() {
  return { maximized: isMaximised(), fullScreen: isFullScreen(), captions: captionsShown, dark: darkChrome };
}

function sendWindowState() {
  const s = windowState();
  const key = JSON.stringify(s);
  if (key === lastWindowState) return;
  lastWindowState = key;
  sendToPage('desktop:window-state', s);
}

/**
 * Shown when the cursor reaches the very top edge of the window (above the header's search and
 * profile buttons), and hidden again once it moves below the buttons.
 */
function pollCaptions() {
  if (!mainWin || mainWin.isDestroyed() || !mainWin.isVisible() || mainWin.isMinimized()) return;
  const b = mainWin.getContentBounds();
  const p = screen.getCursorScreenPoint();
  const near = !isFullScreen() && p.x >= b.x && p.x < b.x + b.width && p.y >= b.y - 4 && p.y < b.y + (captionsShown ? CAPTION_HEIGHT + 8 : 8);
  if (near === captionsShown) return;
  captionsShown = near;
  sendWindowState();
}

function toggleMaximise() {
  if (!mainWin) return;
  if (isMaximised()) {
    mainWin.unmaximize();
    if (restoreBounds && isMaximised()) mainWin.setBounds(restoreBounds);
  } else {
    restoreBounds = mainWin.getBounds();
    mainWin.maximize();
  }
  setTimeout(sendWindowState, 60);
}

let serverOverride: string | null = null;
try {
  serverOverride = SERVER_ARG ? normaliseServerUrl(SERVER_ARG) : null;
} catch {
  serverOverride = null;
}

function serverOrigin(): string {
  return serverOverride ?? config.get().serverUrl;
}

function createMainWindow(): BrowserWindow {
  const b = config.get().bounds;
  const onScreen = b.x !== undefined && b.y !== undefined && screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return b.x! >= a.x - 50 && b.y! >= a.y - 50 && b.x! < a.x + a.width - 100 && b.y! < a.y + a.height - 100;
  });
  const win = new BrowserWindow({
    width: b.width,
    height: b.height,
    ...(onScreen ? { x: b.x, y: b.y } : {}),
    minWidth: 640,
    minHeight: 400,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    titleBarStyle: 'hidden',
    title: 'opex',
    icon: path.join(ASSETS, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  if (b.maximized) win.maximize();

  // Stay on the opex server; anything else opens in the default browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith('file:') || sameOrigin(url, serverOrigin())) return;
    e.preventDefault();
    if (/^https?:/i.test(url)) void shell.openExternal(url);
  });
  win.webContents.on('before-input-event', (_e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F5' || (input.control && input.key.toLowerCase() === 'r')) win.webContents.reload();
    if (input.key === 'F11' && win === mainWin) setFullScreen(!isFullScreen());
    if (DEV && input.key === 'F12') win.webContents.toggleDevTools();
  });
  // A page reload or navigation away from the player must not leave mpv playing.
  win.webContents.on('did-start-navigation', (d) => {
    if (d.isMainFrame && !d.isSameDocument && playing) void stopPlayback();
  });

  const sync = () => {
    syncVideoBounds();
    sendWindowState();
  };
  win.on('move', sync);
  win.on('resize', sync);
  win.on('maximize', sync);
  win.on('unmaximize', sync);
  win.on('enter-full-screen', () => {
    if (win === mainWin) {
      fullScreen = true;
      fitFullScreen(true);
    }
    sync();
  });
  win.on('leave-full-screen', () => {
    if (win === mainWin) {
      fullScreen = false;
      fitFullScreen(false);
    }
    sync();
  });
  win.webContents.on('did-finish-load', () => {
    lastWindowState = '';
    sendWindowState();
  });
  win.on('focus', () => raiseVideoBehind());
  win.on('show', () => {
    if (playing) showVideo();
  });
  win.on('restore', () => {
    if (playing) showVideo();
  });
  win.on('minimize', () => videoWin?.hide());
  win.on('hide', () => videoWin?.hide());
  win.on('close', (e) => {
    saveBounds();
    if (!quitting && config.get().closeToTray && tray) {
      e.preventDefault();
      if (playing) void stopPlayback().then(() => sendToPage('native:media-key', 'stop' satisfies NativeMediaKey));
      win.hide();
    }
  });
  win.on('closed', () => {
    mainWin = null;
    if (!quitting) app.quit();
  });
  return win;
}

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

/**
 * Where mpv draws. `setBounds` takes a box inside the main window's content, in DIPs
 * (the whole content, or the mini player's box).
 */
interface VideoSurface {
  readonly hwnd: bigint;
  setBounds(r: Electron.Rectangle): void;
  /** Show it without taking focus, under the page. */
  show(): void;
  hide(): void;
  isVisible(): boolean;
  /** Put it back under the page. True once nothing more is needed. */
  settle(): boolean;
  /** Square corners (full screen, the mini player), where the surface has corners of its own. */
  square(on: boolean): void;
  /** Into another window (the pop-out player, and back to the main one). Absent: it can't move. */
  moveInto?(win: BrowserWindow): void;
}

/**
 * Windows: a child window inside the main window, under Chromium's layer (win32.ts). The
 * picture is then part of the "opex" window, so window capture (Discord, OBS) shows it.
 */
/** Black round the mini player's picture, in DIPs (see hostSurface). */
const MINI_MARGIN = 48;

function hostSurface(host: VideoHost, win: BrowserWindow): VideoSurface {
  let owner = win;
  let bounds: Electron.Rectangle | null = null;
  let keeper: NodeJS.Timeout | null = null;
  // The host is a Win32 window: physical pixels, from the content's top left. The mini player
  // gets a black margin, so while it's dragged or scrolled the gap between the page's hole and
  // the picture (they move a frame or two apart) is black, not the desktop behind the app.
  const place = (r: Electron.Rectangle, show: boolean) => {
    const c = owner.getContentBounds();
    const p = screen.dipToScreenRect(owner, c);
    const size = { width: p.width, height: p.height };
    if (r.x === 0 && r.y === 0 && r.width === c.width && r.height === c.height) return host.place({ x: 0, y: 0, ...size }, show);
    const k = c.width > 0 ? p.width / c.width : 1;
    host.place({ x: r.x * k, y: r.y * k, width: r.width * k, height: r.height * k }, show, MINI_MARGIN * k, size);
  };
  return {
    hwnd: host.hwnd,
    setBounds(r) {
      bounds = r;
      if (!owner.isDestroyed()) place(r, false);
    },
    show() {
      if (bounds && !owner.isDestroyed()) place(bounds, true);
      // Chromium can make (or remake) its layer under the video at any time.
      keeper ??= setInterval(() => host.settle(), 500);
    },
    hide() {
      if (keeper) clearInterval(keeper);
      keeper = null;
      host.hide();
    },
    isVisible: () => host.visible(),
    settle: () => host.settle(),
    square: () => {},
    moveInto(next) {
      if (next.isDestroyed() || next === owner) return;
      owner = next;
      host.moveInto(hwndOf(next.getNativeWindowHandle()));
    },
  };
}

/**
 * Elsewhere (or if the host can't be made): a separate BaseWindow kept directly behind the
 * main window. A BaseWindow, not a BrowserWindow: a BrowserWindow puts Chromium's own child
 * windows over mpv's surface, so the video stayed black with sound.
 */
function baseWindowSurface(): VideoSurface {
  const w = new BaseWindow({
    show: false,
    frame: false,
    transparent: false,
    backgroundColor: '#000000',
    skipTaskbar: true,
    focusable: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    hasShadow: false,
    title: 'opex video',
  });
  const hwnd = hwndOf(w.getNativeWindowHandle());
  const raise = () => {
    w.moveTop();
    mainWin?.moveTop();
  };
  return {
    hwnd,
    setBounds(r) {
      if (!mainWin) return;
      const c = mainWin.getContentBounds();
      w.setBounds({ x: c.x + r.x, y: c.y + r.y, width: r.width, height: r.height });
    },
    show() {
      if (!w.isVisible()) w.showInactive();
      raise();
    },
    hide: () => w.hide(),
    isVisible: () => w.isVisible(),
    settle() {
      raise();
      return keepMpvOnTop(hwnd);
    },
    square: (on) => setSquareCorners(hwnd, on),
  };
}

function ensureVideoWindow(): VideoSurface {
  if (videoWin) return videoWin;
  const host = mainWin && !mainWin.isDestroyed() ? createVideoHost(hwndOf(mainWin.getNativeWindowHandle())) : null;
  videoWin = host && mainWin ? hostSurface(host, mainWin) : baseWindowSurface();
  videoWin.square(isFullScreen() || videoRect !== null);
  syncVideoBounds();
  return videoWin;
}

/** The mini player's box in the page (CSS px), or null: the video fills the window. */
let videoRect: NativeVideoRect | null = null;

function syncVideoBounds() {
  if (videoInPip && pipWin && !pipWin.isDestroyed() && videoWin) {
    const p = pipWin.getContentBounds();
    return videoWin.setBounds({ x: 0, y: 0, width: p.width, height: p.height });
  }
  if (!mainWin || !videoWin) return;
  const c = mainWin.getContentBounds();
  if (!videoRect) return videoWin.setBounds({ x: 0, y: 0, width: c.width, height: c.height });
  // CSS px to window px (DIPs): the page's zoom.
  const z = mainWin.webContents.getZoomFactor() || 1;
  videoWin.setBounds({
    x: Math.round(videoRect.x * z),
    y: Math.round(videoRect.y * z),
    width: Math.max(1, Math.round(videoRect.width * z)),
    height: Math.max(1, Math.round(videoRect.height * z)),
  });
}

function validRect(r: unknown): NativeVideoRect | null {
  if (!r || typeof r !== 'object') return null;
  const { x, y, width, height } = r as Record<string, unknown>;
  const nums = [x, y, width, height];
  if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  if ((width as number) < 1 || (height as number) < 1) return null;
  return { x: x as number, y: y as number, width: width as number, height: height as number };
}

function showVideo() {
  const v = ensureVideoWindow();
  syncVideoBounds();
  v.show();
  uncoverVideo(5);
}

/** Keep the video under the page (and, for a separate window, directly behind it). */
function raiseVideoBehind() {
  if (!playing || !videoWin || !mainWin || !videoWin.isVisible()) return;
  videoWin.settle();
}

function saveBounds() {
  if (!mainWin || mainWin.isDestroyed() || isFullScreen()) return;
  const maximized = mainWin.isMaximized();
  const n = maximized ? config.get().bounds : mainWin.getNormalBounds();
  config.set({ bounds: { x: n.x, y: n.y, width: n.width, height: n.height, maximized } });
}

function setPlaying(on: boolean) {
  if (playing === on) return;
  playing = on;
  if (on) {
    showVideo();
    registerMediaKeys();
  } else {
    videoWin?.hide();
    globalShortcut.unregisterAll();
  }
  refreshTrayMenu();
}

async function stopPlayback() {
  videoRect = null;
  closePip();
  setPlaying(false);
  await player?.stop();
}

// ── pop-out player ───────────────────────────────────────────────────────
// Picture in picture: the picture in a small window of its own, on top of other apps. mpv's
// window moves into it, so it's the same playback; its buttons are handled by the page.

let pipWin: BrowserWindow | null = null;
let videoInPip = false;
let pipInfo: NativePopOutInfo = { title: '', playing: false };
let pipHover = false;
let pipPoll: NodeJS.Timeout | null = null;

function sendPipState() {
  if (pipWin && !pipWin.isDestroyed()) pipWin.webContents.send('pip:state', { ...pipInfo, hover: pipHover });
}

function openPip(info: NativePopOutInfo) {
  pipInfo = info;
  if (pipWin && !pipWin.isDestroyed()) return sendPipState();
  const v = ensureVideoWindow();
  if (!v.moveInto || !mainWin || mainWin.isDestroyed()) return; // this surface can't leave the main window
  const area = screen.getDisplayMatching(mainWin.getBounds()).workArea;
  const width = Math.round(Math.min(480, area.width / 3));
  const height = Math.round((width * 9) / 16);
  const win = new BrowserWindow({
    width,
    height,
    x: area.x + area.width - width - 24,
    y: area.y + area.height - height - 24,
    minWidth: 256,
    minHeight: 144,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    maximizable: false,
    fullscreenable: false,
    title: 'opex',
    icon: path.join(ASSETS, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  pipWin = win;
  win.setAspectRatio(16 / 9);
  win.setAlwaysOnTop(true, 'floating');
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('resize', syncVideoBounds);
  win.on('closed', () => {
    if (pipWin !== win) return; // closed from here (closePip)
    pipWin = null;
    returnVideo();
    // Closed some other way (Alt+F4): the player goes back into the app.
    sendToPage('native:pop-out-action', 'back' satisfies NativePopOutAction);
  });
  win.webContents.once('did-finish-load', sendPipState);
  win.once('ready-to-show', () => {
    if (pipWin !== win) return;
    v.moveInto!(win);
    videoInPip = true;
    syncVideoBounds();
    if (playing) {
      v.show();
      uncoverVideo(10);
    }
    win.showInactive();
    pipPoll ??= setInterval(pollPipHover, 150);
  });
  void win.loadFile(path.join(ASSETS, 'pip.html'));
}

/** The window gets no mouse events over its drag region (all of it): watch the cursor here. */
function pollPipHover() {
  if (!pipWin || pipWin.isDestroyed()) return;
  const p = screen.getCursorScreenPoint();
  const b = pipWin.getBounds();
  const over = p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
  if (over === pipHover) return;
  pipHover = over;
  sendPipState();
}

/** The picture back in the main window. */
function returnVideo() {
  if (pipPoll) clearInterval(pipPoll);
  pipPoll = null;
  pipHover = false;
  if (!videoInPip) return;
  videoInPip = false;
  if (!videoWin?.moveInto || !mainWin || mainWin.isDestroyed()) return;
  videoWin.moveInto(mainWin);
  syncVideoBounds();
  if (playing) {
    videoWin.show();
    uncoverVideo(10);
  }
}

function closePip() {
  const win = pipWin;
  if (!win) return;
  pipWin = null;
  returnVideo();
  if (!win.isDestroyed()) win.destroy();
}

function validPopOut(arg: unknown): NativePopOutInfo | null {
  if (!arg || typeof arg !== 'object') return null;
  const { title, playing: on } = arg as Record<string, unknown>;
  return { title: typeof title === 'string' ? title.slice(0, 300) : '', playing: on === true };
}

// ── media keys ───────────────────────────────────────────────────────────

function registerMediaKeys() {
  const keys: [string, NativeMediaKey][] = [
    ['MediaPlayPause', 'playpause'],
    ['MediaNextTrack', 'next'],
    ['MediaPreviousTrack', 'previous'],
    ['MediaStop', 'stop'],
  ];
  for (const [accel, key] of keys) {
    try {
      globalShortcut.register(accel, () => sendToPage('native:media-key', key));
    } catch {
      /* another app owns it */
    }
  }
}

// ── IPC: window.opexNative ───────────────────────────────────────────────

function fromMain(e: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return !!mainWin && e.sender === mainWin.webContents && sameOrigin(e.senderFrame?.url ?? '', serverOrigin());
}

/** The page may only point mpv at its own server. */
function allowedMediaUrl(url: unknown): url is string {
  return typeof url === 'string' && sameOrigin(url, serverOrigin()) && /^https?:/i.test(url);
}

/** A subtitle speed from the page: the frame-rate ratios auto sync finds sit well inside 0.5–2. */
function validSpeed(s: unknown): number {
  return typeof s === 'number' && Number.isFinite(s) && s >= 0.5 && s <= 2 ? s : 1;
}

function validSubtitle(s: unknown): NativeSubtitle | null {
  const v = s as NativeSubtitle | null;
  if (!v || typeof v !== 'object') return null;
  if (v.kind === 'off') return v;
  if (v.kind === 'embedded' && Number.isInteger(v.streamIndex) && v.streamIndex >= 0) return v;
  if (v.kind === 'external' && allowedMediaUrl(v.url)) return { kind: 'external', url: v.url, title: String(v.title ?? '').slice(0, 200), language: String(v.language ?? '').slice(0, 16) };
  return null;
}

function validStyle(s: unknown): NativeSubtitleStyle | undefined {
  const v = s as NativeSubtitleStyle | undefined;
  if (!v || typeof v.scale !== 'number' || !Number.isFinite(v.scale) || !['bottom', 'raised', 'top'].includes(v.position)) return undefined;
  const out: NativeSubtitleStyle = { scale: v.scale, position: v.position };
  if (typeof v.lift === 'number' && Number.isFinite(v.lift)) out.lift = v.lift;
  if (v.font && ['sans', 'serif', 'mono', 'rounded'].includes(v.font)) out.font = v.font;
  if (v.color && ['white', 'yellow', 'cyan', 'green'].includes(v.color)) out.color = v.color;
  if (typeof v.background === 'number' && Number.isFinite(v.background)) out.background = v.background;
  if (v.edge && ['auto', 'none', 'shadow', 'outline', 'raised'].includes(v.edge)) out.edge = v.edge;
  if (typeof v.bold === 'boolean') out.bold = v.bold;
  return out;
}

function registerIpc() {
  ipcMain.handle('update:status', (e) => (fromMain(e) ? updater.status() : null));
  ipcMain.handle('update:check', async (e) => (fromMain(e) ? (UPDATES_ON ? updater.check() : updater.status()) : null));
  ipcMain.handle('update:install', async (e) => {
    if (!fromMain(e) || !UPDATES_ON) return;
    await updater.install();
  });
  ipcMain.handle('native:player-version', async (e) => {
    if (!fromMain(e)) return null;
    const exe = mpvExe();
    return exe ? mpvVersion(exe) : null;
  });
  ipcMain.handle('native:load', async (e, raw: NativeLoadRequest) => {
    if (!fromMain(e)) throw new Error('Not allowed');
    if (!allowedMediaUrl(raw?.url)) throw new Error('The stream must come from the opex server');
    const req: NativeLoadRequest = {
      url: raw.url,
      startS: Math.max(0, Number(raw.startS) || 0),
      audioStreamIndex: Number.isInteger(raw.audioStreamIndex) ? raw.audioStreamIndex : null,
      subtitle: validSubtitle(raw.subtitle) ?? { kind: 'off' },
      title: typeof raw.title === 'string' ? raw.title.slice(0, 300) : undefined,
      subtitleDelayS: Number.isFinite(raw.subtitleDelayS) ? raw.subtitleDelayS : 0,
      subtitleSpeed: validSpeed(raw.subtitleSpeed),
      subtitleStyle: validStyle(raw.subtitleStyle),
    };
    const p = await ensurePlayer();
    setPlaying(true);
    await p.load(req);
  });
  ipcMain.handle('native:stop', async (e) => {
    if (!fromMain(e)) return;
    await stopPlayback();
  });
  const on = <T>(channel: string, fn: (p: PlayerController, mp: Mpv, arg: T) => unknown) =>
    ipcMain.on(channel, (e, arg: T) => {
      if (!fromMain(e) || !player || !mpv) return;
      void Promise.resolve(fn(player, mpv, arg)).catch(() => undefined);
    });
  on('native:play', (_p, m) => m.set('pause', false));
  on('native:pause', (_p, m) => m.set('pause', true));
  on<number>('native:seek', (_p, m, t) => Number.isFinite(t) && m.command('seek', Math.max(0, t), 'absolute+exact'));
  on<number>('native:volume', (_p, m, v) => Number.isFinite(v) && m.set('volume', Math.round(Math.max(0, Math.min(1, v)) * 100)));
  on<boolean>('native:mute', (_p, m, v) => m.set('mute', v === true));
  on<number | null>('native:audio', (p, _m, i) => p.setAudioTrack(Number.isInteger(i) ? i : null));
  on<NativeSubtitle>('native:subtitle', (p, _m, s) => {
    const v = validSubtitle(s);
    return v && p.setSubtitle(v);
  });
  on<number>('native:sub-delay', (_p, m, s) => Number.isFinite(s) && m.set('sub-delay', s));
  on<number>('native:sub-speed', (_p, m, s) => m.set('sub-speed', validSpeed(s)));
  on<NativeSubtitleStyle>('native:sub-style', async (p, _m, s) => {
    const v = validStyle(s);
    if (v) await p.setSubtitleStyle(v);
  });

  // The mini player: mpv's window follows its box in the page; null puts it back full size.
  // The reply tells the page mpv's window has moved, so its box can follow it there.
  ipcMain.handle('native:video-rect', (e, arg: unknown) => {
    if (!fromMain(e)) return false;
    videoRect = validRect(arg);
    videoWin?.square(isFullScreen() || videoRect !== null);
    syncVideoBounds();
    raiseVideoBehind();
    return true;
  });

  // The pop-out player: opened, updated or closed by the page; its buttons come back here.
  ipcMain.on('native:pop-out', (e, arg: unknown) => {
    if (!fromMain(e)) return;
    const info = validPopOut(arg);
    if (info) openPip(info);
    else closePip();
  });
  ipcMain.on('pip:action', (e, a: unknown) => {
    if (!pipWin || pipWin.isDestroyed() || e.sender !== pipWin.webContents) return;
    if (a === 'toggle') sendToPage('native:media-key', 'playpause' satisfies NativeMediaKey);
    else if (a === 'back' || a === 'close') {
      closePip();
      if (a === 'back') showMain();
      sendToPage('native:pop-out-action', a satisfies NativePopOutAction);
    }
  });

  ipcMain.on('desktop:chrome', (e, arg: { dark?: boolean }) => {
    if (!mainWin || e.sender !== mainWin.webContents) return;
    darkChrome = arg?.dark !== false;
    sendWindowState();
  });
  // Window controls and full screen, from the main window's page only.
  ipcMain.handle('desktop:window-state', (e) => (mainWin && e.sender === mainWin.webContents ? windowState() : null));
  ipcMain.on('desktop:window', (e, action: unknown) => {
    if (!mainWin || mainWin.isDestroyed() || e.sender !== mainWin.webContents) return;
    if (action === 'minimize') mainWin.minimize();
    else if (action === 'maximize') toggleMaximise();
    else if (action === 'close') mainWin.close();
    else if (action === 'fullscreen') setFullScreen(!isFullScreen());
    else if (action === 'leave-fullscreen') setFullScreen(false);
  });

  // Settings / connect page (local file, its own preload).
  const fromLocal = (e: IpcMainEvent | IpcMainInvokeEvent) => (e.senderFrame?.url ?? '').startsWith('file:');
  ipcMain.handle('desktop:get-config', (e) => {
    if (!fromLocal(e)) return null;
    return { config: config.get(), mpv: mpvExe(), loginItem: startsAtLogin(), version: app.getVersion() };
  });
  ipcMain.handle('desktop:save-config', async (e, patch: Partial<DesktopConfig> & { startAtLogin?: boolean }) => {
    if (!fromLocal(e)) throw new Error('Not allowed');
    const clean: Partial<DesktopConfig> = {};
    if (typeof patch.serverUrl === 'string') clean.serverUrl = normaliseServerUrl(patch.serverUrl);
    if (typeof patch.startServer === 'boolean') clean.startServer = patch.startServer;
    if (typeof patch.mpvPath === 'string') clean.mpvPath = patch.mpvPath.trim();
    if (typeof patch.closeToTray === 'boolean') clean.closeToTray = patch.closeToTray;
    if (typeof patch.audioPassthrough === 'boolean') clean.audioPassthrough = patch.audioPassthrough;
    const before = config.get();
    config.set(clean);
    if (typeof patch.startAtLogin === 'boolean') setStartAtLogin(patch.startAtLogin);
    // mpv picks up a new path / passthrough setting on its next start.
    if (clean.mpvPath !== undefined || clean.audioPassthrough !== undefined) {
      await stopPlayback();
      await mpv?.quit();
    }
    refreshTrayMenu();
    if (before.serverUrl !== config.get().serverUrl) {
      serverOverride = null;
      void connect();
    }
    return config.get();
  });
  ipcMain.handle('desktop:retry', (e) => {
    if (!fromLocal(e)) return;
    void connect();
  });
  ipcMain.handle('desktop:open-settings', (e) => {
    if (!fromLocal(e)) return;
    openSettings();
  });
}

// ── connecting to the server ─────────────────────────────────────────────

function showConnectPage(state: 'connecting' | 'starting' | 'offline', detail = '') {
  if (!mainWin) return;
  const q = new URLSearchParams({ state, url: serverOrigin(), detail });
  void mainWin.loadFile(path.join(ASSETS, 'connect.html'), { search: q.toString() });
}

let connecting = false;
async function connect() {
  if (connecting || !mainWin) return;
  connecting = true;
  try {
    const c = config.get();
    const url = serverOrigin();
    let ok = await serverHealthy(url);
    if (!ok && c.startServer && isLocalServer(url)) {
      showConnectPage('starting');
      try {
        launchServerTray(process.execPath, app.isPackaged, app.getAppPath());
        ok = await waitForServer(url, 90_000);
      } catch (err) {
        showConnectPage('offline', (err as Error).message);
        return;
      }
    }
    if (!ok) return showConnectPage('offline');
    await mainWin.loadURL(url);
  } finally {
    connecting = false;
  }
}

function openSettings() {
  if (settingsWin && !settingsWin.isDestroyed()) return settingsWin.focus();
  settingsWin = new BrowserWindow({
    width: 560,
    height: 680,
    resizable: false,
    minimizable: false,
    maximizable: false,
    title: 'opex settings',
    icon: path.join(ASSETS, 'icon.png'),
    backgroundColor: '#141414',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  void settingsWin.loadFile(path.join(ASSETS, 'connect.html'), { search: 'state=settings' });
  settingsWin.on('closed', () => {
    settingsWin = null;
  });
}

// ── tray & login item ────────────────────────────────────────────────────

/** Packaged: opex.exe --hidden. From source: electron.exe <app> --hidden. */
function loginArgs(): string[] {
  return app.isPackaged ? ['--hidden'] : [app.getAppPath(), '--hidden'];
}

function setStartAtLogin(on: boolean) {
  app.setLoginItemSettings({ openAtLogin: on, args: loginArgs() });
}

function startsAtLogin(): boolean {
  return app.getLoginItemSettings({ args: loginArgs() }).openAtLogin;
}

function showMain() {
  if (!mainWin) return;
  if (mainWin.isMinimized()) mainWin.restore();
  mainWin.show();
  mainWin.focus();
}

function refreshTrayMenu() {
  if (!tray) return;
  const c = config.get();
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open opex', click: showMain },
      ...(playing ? [{ label: 'Play / pause', click: () => sendToPage('native:media-key', 'playpause') }] : []),
      { type: 'separator' },
      { label: 'Start at login', type: 'checkbox', checked: startsAtLogin(), click: (i) => setStartAtLogin(i.checked) },
      {
        label: 'Start opex Server on this PC',
        type: 'checkbox',
        checked: c.startServer,
        enabled: isLocalServer(c.serverUrl),
        click: (i) => {
          config.set({ startServer: i.checked });
          if (i.checked) void connect();
        },
      },
      { label: 'Settings…', click: openSettings },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]),
  );
}

function createTray() {
  const img = nativeImage.createFromPath(path.join(ASSETS, 'tray.png')).resize({ width: 16, height: 16, quality: 'best' });
  tray = new Tray(img);
  tray.setToolTip('opex');
  tray.on('click', showMain);
  refreshTrayMenu();
}

// ── lifecycle ────────────────────────────────────────────────────────────

app.on('second-instance', (_e, argv) => {
  if (!argv.includes('--quit')) return showMain();
  // The installer is closing opex to update it: open the Player again afterwards if it's showing.
  if (mainWin && !mainWin.isDestroyed() && mainWin.isVisible()) leaveReopenNote();
  app.quit();
});

app.on('before-quit', () => {
  quitting = true;
  saveBounds();
});

app.on('will-quit', (e) => {
  globalShortcut.unregisterAll();
  if (mpv?.running) {
    e.preventDefault();
    const m = mpv;
    mpv = null;
    void m.quit().finally(() => app.quit());
  }
});

app.on('window-all-closed', () => {
  // Kept alive by the tray; quitting is explicit.
});

if (RUNS) void app.whenReady().then(async () => {
  registerIpc();
  createTray();
  mainWin = createMainWindow();
  setInterval(pollCaptions, 120);
  if (!START_HIDDEN) mainWin.once('ready-to-show', () => mainWin?.show());
  showConnectPage('connecting');
  if (UPDATES_ON) updater.start();
  await connect();
});
