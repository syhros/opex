/**
 * Full screen for the opex desktop app (the preload's `window.opexWindow`). The whole window
 * goes full screen, not an element: the video is drawn by mpv in a window behind this one, and
 * the app's own pages and menus stay usable. In a browser this is absent and callers fall back
 * to the Fullscreen API.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';

interface OpexWindowBridge {
  toggleFullScreen(): void;
  leaveFullScreen(): void;
  isFullScreen(): boolean;
  onFullScreen(listener: (on: boolean) => void): () => void;
}

export function desktopWindow(): OpexWindowBridge | null {
  if (typeof window === 'undefined') return null;
  const w = (window as unknown as { opexWindow?: OpexWindowBridge }).opexWindow;
  return w && typeof w.toggleFullScreen === 'function' ? w : null;
}

/** The desktop app's window full screen state, or null in a browser. */
export function useDesktopFullScreen(): { fullScreen: boolean; toggle: () => void; leave: () => void } | null {
  const bridge = desktopWindow();
  const [fullScreen, setFullScreen] = useState(() => bridge?.isFullScreen() ?? false);
  useEffect(() => bridge?.onFullScreen(setFullScreen), [bridge]);
  const toggle = useCallback(() => bridge?.toggleFullScreen(), [bridge]);
  const leave = useCallback(() => bridge?.leaveFullScreen(), [bridge]);
  return useMemo(() => (bridge ? { fullScreen, toggle, leave } : null), [bridge, fullScreen, toggle, leave]);
}

/** True when a key press is aimed at a text field (shortcuts leave those alone). */
export function typingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable;
}
