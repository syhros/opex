import { creditsSkip, upNextStart } from './credits';
import { showSkipIntro } from './intro';

/**
 * What the player does around the intro and the end of a title: skipping the intro (by itself
 * when playing on from the episode before), skipping credits, and Up Next with its countdown.
 *
 * Pure: the player feeds it facts once a second (and on every change) and carries out the
 * actions it returns; tests do the same with plain numbers. One state lasts one title: the
 * player starts afresh for each.
 */

type Range = { start: number; end: number };
type Credits = { start: number; scenes: Range[] } | null | undefined;

export interface FlowFacts {
  /** Playback position, whole seconds. */
  t: number;
  durationS: number;
  ended: boolean;
  intro: Range | null | undefined;
  /** A "previously on" before the intro, with its own Skip (D9). */
  recap?: Range | null;
  credits: Credits;
  creditsStartS: number | null;
  /** What plays next (an episode, the playlist's next entry, the next film of a collection). */
  next: { kind: string } | null;
  inPlaylist: boolean;
  skipIntro: 'off' | 'button' | 'auto';
  autoplayNext: boolean;
  /** This title was reached by playing on (or next/previous), not opened fresh. */
  continued: boolean;
  nowMs: number;
}

export interface FlowState {
  /** The intro was skipped by itself (once per title). */
  autoSkipped: boolean;
  /** The recap was skipped by itself (once per title). */
  recapAutoSkipped?: boolean;
  /** After an automatic skip: "Watch intro" (or recap) goes back to `to`, until `untilMs`. */
  introSkipped: { to: number; untilMs: number; part?: Part } | null;
  upNextDismissed: boolean;
  /** When the Up Next countdown runs out. */
  countdownEndsAt: number | null;
  /** Moved on to the next title already (do it once). */
  advanced: boolean;
}

export const initialFlow: FlowState = { autoSkipped: false, introSkipped: null, upNextDismissed: false, countdownEndsAt: null, advanced: false };

type Part = 'intro' | 'recap';

export type FlowAction = { type: 'seek'; to: number } | { type: 'next' };

export interface FlowView {
  /** The intro (or recap) button: skip it now, or go back to it after an automatic skip. */
  intro: { kind: 'skip' | 'watch'; to: number; part: Part } | null;
  /** The credits button and where it seeks to. */
  credits: { label: string; to: number } | null;
  /** Up Next, with seconds left before it plays by itself (null: it waits to be chosen). */
  upNext: { countdown: number | null } | null;
}

const INTRO_UNDO_MS = 8000;
const COUNTDOWN_MS = 10_000;

/** Episodes and playlists play on; the next film in a collection is only offered. */
const autoplays = (f: FlowFacts): boolean => f.autoplayNext && (f.inPlaylist || f.next?.kind === 'episode');

/** With scenes in the credits (Marvel-style), Up Next waits until the last one has played. */
function upNextShows(s: FlowState, f: FlowFacts): boolean {
  if (!f.next || s.upNextDismissed || f.durationS <= 60) return false;
  return f.ended || f.t >= upNextStart(f.credits, f.creditsStartS, f.durationS);
}

/** Move the flow on for the latest facts. Returns the same state object when nothing changed. */
export function stepFlow(state: FlowState, f: FlowFacts): { state: FlowState; actions: FlowAction[] } {
  let s = state;
  const actions: FlowAction[] = [];
  const set = (patch: Partial<FlowState>) => (s = { ...s, ...patch });

  // "Skip automatically": only when playing on, so a sitting starts with the intro. A recap goes the same way.
  if (f.recap && f.skipIntro === 'auto' && !s.recapAutoSkipped && f.continued && showSkipIntro(f.recap, f.t)) {
    set({ recapAutoSkipped: true, introSkipped: { to: f.recap.start, untilMs: f.nowMs + INTRO_UNDO_MS, part: 'recap' } });
    actions.push({ type: 'seek', to: f.recap.end });
  } else if (f.intro && f.skipIntro === 'auto' && !s.autoSkipped && f.continued && showSkipIntro(f.intro, f.t)) {
    set({ autoSkipped: true, introSkipped: { to: f.intro.start, untilMs: f.nowMs + INTRO_UNDO_MS, part: 'intro' } });
    actions.push({ type: 'seek', to: f.intro.end });
  }
  if (s.introSkipped && f.nowMs >= s.introSkipped.untilMs) set({ introSkipped: null });

  const counting = upNextShows(s, f) && autoplays(f);
  if (!counting && s.countdownEndsAt !== null) set({ countdownEndsAt: null });
  if (counting && s.countdownEndsAt === null) set({ countdownEndsAt: f.nowMs + COUNTDOWN_MS });

  const runOut = counting && s.countdownEndsAt !== null && f.nowMs >= s.countdownEndsAt;
  const endedOn = f.ended && !!f.next && autoplays(f) && !s.upNextDismissed;
  if (!s.advanced && (runOut || endedOn)) {
    set({ advanced: true });
    actions.push({ type: 'next' });
  }
  return { state: s, actions };
}

/** What to show for the current state and facts. */
export function flowView(s: FlowState, f: FlowFacts): FlowView {
  const upNext = upNextShows(s, f);
  let intro: FlowView['intro'] = null;
  if (!upNext) {
    if (s.introSkipped) intro = { kind: 'watch', to: s.introSkipped.to, part: s.introSkipped.part ?? 'intro' };
    else if (f.recap && f.skipIntro !== 'off' && showSkipIntro(f.recap, f.t)) intro = { kind: 'skip', to: f.recap.end, part: 'recap' };
    else if (f.intro && f.skipIntro !== 'off' && showSkipIntro(f.intro, f.t)) intro = { kind: 'skip', to: f.intro.end, part: 'intro' };
  }
  const cs = creditsSkip(f.credits, f.t, f.durationS);
  // "Skip credits" with nothing after them is moot when something plays next.
  const credits = cs && !(cs.to === null && (upNext || f.next)) ? { label: cs.label, to: cs.to ?? Math.max(0, f.durationS - 0.5) } : null;
  const countdown = s.countdownEndsAt === null ? null : Math.max(0, Math.ceil((s.countdownEndsAt - f.nowMs) / 1000));
  return { intro, credits, upNext: upNext ? { countdown: autoplays(f) ? countdown : null } : null };
}

/** "Watch intro" chosen: go back to it. */
export function watchIntro(s: FlowState): { state: FlowState; actions: FlowAction[] } {
  if (!s.introSkipped) return { state: s, actions: [] };
  return { state: { ...s, introSkipped: null }, actions: [{ type: 'seek', to: s.introSkipped.to }] };
}

/** Up Next cancelled: it stays away for this title. */
export const dismissUpNext = (s: FlowState): FlowState => ({ ...s, upNextDismissed: true, countdownEndsAt: null });
