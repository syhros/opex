import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { dismissUpNext, flowView, initialFlow, stepFlow, watchIntro, type FlowAction, type FlowFacts, type FlowView } from '@/lib/playbackFlow';

/**
 * The player's intro, credits and Up Next behaviour (lib/playbackFlow.ts), driven by React:
 * facts in on every render, a clock while a countdown or "Watch intro" runs, and the flow's
 * seeks and "next" carried out through the player's own actions. The player is remounted for
 * each title, so the flow starts afresh with it.
 */
export function usePlaybackFlow(
  facts: Omit<FlowFacts, 'nowMs'>,
  act: { seekTo: (t: number) => void; goNext: () => void },
): FlowView & { pressIntro: () => void; dismissUpNext: () => void } {
  const [state, setState] = useState(initialFlow);
  const [now, setNow] = useState(() => Date.now());
  const actRef = useRef(act);
  actRef.current = act;
  const run = useCallback((actions: FlowAction[]) => {
    for (const a of actions) {
      if (a.type === 'seek') actRef.current.seekTo(a.to);
      else actRef.current.goNext();
    }
  }, []);

  const timed = state.countdownEndsAt !== null || state.introSkipped !== null;
  useEffect(() => {
    if (!timed) return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [timed]);

  // The player passes new facts each render, so this steps on every render. That's safe:
  // stepFlow returns the same state when nothing changed, and each action it returns is
  // recorded in the state, so stepping again never repeats one.
  const full = useMemo((): FlowFacts => ({ ...facts, nowMs: Math.max(now, Date.now()) }), [facts, now]);
  useEffect(() => {
    const r = stepFlow(state, full);
    if (r.state !== state) setState(r.state);
    run(r.actions);
  }, [state, full, run]);

  const view = flowView(state, full);
  return {
    ...view,
    pressIntro: () => {
      if (view.intro?.kind === 'skip') return act.seekTo(view.intro.to);
      const r = watchIntro(state);
      setState(r.state);
      run(r.actions);
    },
    dismissUpNext: () => setState(dismissUpNext),
  };
}
