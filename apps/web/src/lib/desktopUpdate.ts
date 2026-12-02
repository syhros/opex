import { useEffect, useState } from 'react';
import type { DesktopUpdate, OpexUpdateBridge } from '@opex/shared';

/** The desktop app's own updater (window.opexUpdate), when this page runs inside it. */
export function getUpdateBridge(): OpexUpdateBridge | null {
  if (typeof window === 'undefined') return null;
  return (window as typeof window & { opexUpdate?: OpexUpdateBridge }).opexUpdate ?? null;
}

/** The desktop app's update state, kept current; null outside the app. */
export function useDesktopUpdate(): DesktopUpdate | null {
  const [state, setState] = useState<DesktopUpdate | null>(null);
  useEffect(() => {
    const bridge = getUpdateBridge();
    if (!bridge) return;
    let live = true;
    void bridge
      .status()
      .then((s) => live && s && setState(s))
      .catch(() => undefined);
    const off = bridge.onChange((s) => setState(s));
    return () => {
      live = false;
      off();
    };
  }, []);
  return state;
}
