import { useEffect, useRef, useState } from 'react';

/**
 * Close something after `ms` on screen. The clock stops while the pointer is over it or it holds
 * focus (someone is reading or about to click), and runs on with what was left afterwards.
 * Returns the handlers to spread on the element.
 */
export function useAutoDismiss(active: boolean, ms: number, onDone: () => void) {
  const [held, setHeld] = useState({ pointer: false, focus: false });
  const left = useRef(ms);
  const done = useRef(onDone);
  done.current = onDone;

  useEffect(() => {
    if (!active) left.current = ms;
  }, [active, ms]);

  const paused = held.pointer || held.focus;
  useEffect(() => {
    if (!active || paused) return;
    const started = Date.now();
    const t = setTimeout(() => done.current(), left.current);
    return () => {
      clearTimeout(t);
      left.current = Math.max(0, left.current - (Date.now() - started));
    };
  }, [active, paused]);

  return {
    onPointerEnter: () => setHeld((h) => ({ ...h, pointer: true })),
    onPointerLeave: () => setHeld((h) => ({ ...h, pointer: false })),
    onFocus: () => setHeld((h) => ({ ...h, focus: true })),
    onBlur: (e: React.FocusEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHeld((h) => ({ ...h, focus: false }));
    },
  };
}
