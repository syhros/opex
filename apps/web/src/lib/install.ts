/**
 * Adding opex to a phone's Home Screen. Android browsers (Chrome, Edge, Samsung) offer an
 * install prompt the page can show from a button; iPhone and iPad never let a page add itself,
 * so there the button shows the Share → Add to Home Screen steps instead.
 */
import { useSyncExternalStore } from 'react';
import { isIOSUserAgent } from './capabilities';

/** Chrome's install prompt event (not in TypeScript's DOM types). */
interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export type InstallPlatform = 'ios' | 'android' | 'other';

interface InstallEnv {
  userAgent: string;
  maxTouchPoints: number;
  /** A coarse pointer (a finger) is the main input. */
  coarsePointer: boolean;
  /** Running from the Home Screen (display-mode standalone, or iOS's navigator.standalone). */
  standalone: boolean;
  /** Inside the opex desktop app, which is already an app. */
  desktopApp: boolean;
}

export function installPlatform(env: Pick<InstallEnv, 'userAgent' | 'maxTouchPoints'>): InstallPlatform {
  if (isIOSUserAgent(env.userAgent, env.maxTouchPoints)) return 'ios';
  if (/Android/i.test(env.userAgent)) return 'android';
  return 'other';
}

/** Worth offering: a phone or tablet browser, not already opened from the Home Screen. */
export function shouldOfferInstall(env: InstallEnv): boolean {
  if (env.standalone || env.desktopApp) return false;
  const platform = installPlatform(env);
  return platform === 'ios' || platform === 'android' || (env.coarsePointer && env.maxTouchPoints > 1);
}

function readEnv(): InstallEnv {
  const nav = navigator as Navigator & { standalone?: boolean };
  const media = (q: string) => typeof matchMedia === 'function' && matchMedia(q).matches;
  return {
    userAgent: nav.userAgent,
    maxTouchPoints: nav.maxTouchPoints ?? 0,
    coarsePointer: media('(pointer: coarse)'),
    standalone: nav.standalone === true || media('(display-mode: standalone)') || media('(display-mode: fullscreen)'),
    desktopApp: 'opexNative' in window,
  };
}

/** Opened from the Home Screen: the page already fills the screen. */
export function runningFromHomeScreen(): boolean {
  return typeof window !== 'undefined' && readEnv().standalone;
}

/**
 * The full-screen button would only hand the video to iOS's own player: a Home Screen app on an
 * iPhone, which has no element full screen. That player adds nothing (opex already fills the
 * screen) and iOS shows a "now playing" activity in the Dynamic Island over it (Apple FB17984554).
 */
export function fullscreenIsRedundant(): boolean {
  if (!runningFromHomeScreen()) return false;
  const el = document.documentElement as HTMLElement & { webkitRequestFullscreen?: unknown };
  return typeof el.requestFullscreen !== 'function' && typeof el.webkitRequestFullscreen !== 'function';
}

// The prompt event fires once, early, whether or not anything is listening yet: keep it.
let deferred: InstallPromptEvent | null = null;
let installedNow = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // we show our own button and banner instead of the browser's mini bar
    deferred = e as InstallPromptEvent;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    installedNow = true;
    notify();
  });
}

interface InstallState {
  /** Show the Add to Home Screen button and banner. */
  offer: boolean;
  platform: InstallPlatform;
  /** The browser's own install prompt is ready (Android). Otherwise show the steps. */
  canPrompt: boolean;
}

let snapshot: InstallState | null = null;
function getSnapshot(): InstallState {
  const env = readEnv();
  const next: InstallState = {
    offer: !installedNow && shouldOfferInstall(env),
    platform: installPlatform(env),
    canPrompt: deferred !== null,
  };
  if (!snapshot || snapshot.offer !== next.offer || snapshot.platform !== next.platform || snapshot.canPrompt !== next.canPrompt) {
    snapshot = next;
  }
  return snapshot;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useInstall(): InstallState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Shows the browser's install prompt. Resolves true when the person chose Install. */
export async function promptInstall(): Promise<boolean> {
  const e = deferred;
  if (!e) return false;
  deferred = null; // a prompt event can only be used once
  notify();
  await e.prompt();
  const { outcome } = await e.userChoice;
  return outcome === 'accepted';
}

const BANNER_KEY = 'opex.installBanner';

/** The first-launch banner shows until it's dismissed or opex is installed. */
export function bannerDismissed(): boolean {
  try {
    return localStorage.getItem(BANNER_KEY) === 'dismissed';
  } catch {
    return false;
  }
}

export function dismissBanner(): void {
  try {
    localStorage.setItem(BANNER_KEY, 'dismissed');
  } catch {
    /* private mode: it shows again next time */
  }
}
