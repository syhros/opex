import { describe, expect, it } from 'vitest';
import { dismissUpNext, flowView, initialFlow, stepFlow, watchIntro, type FlowFacts, type FlowState } from './playbackFlow';

const episode: FlowFacts = {
  t: 0,
  durationS: 1500,
  ended: false,
  intro: { start: 60, end: 120 },
  credits: null,
  creditsStartS: 1440,
  next: { kind: 'episode' },
  inPlaylist: false,
  skipIntro: 'button',
  autoplayNext: true,
  continued: false,
  nowMs: 0,
};

/** Play through `facts` one after another, carrying state and collecting actions. */
function run(steps: Partial<FlowFacts>[], base = episode, start: FlowState = initialFlow) {
  let state = start;
  const actions: unknown[] = [];
  let facts = base;
  for (const s of steps) {
    facts = { ...facts, ...s };
    const r = stepFlow(state, facts);
    state = r.state;
    actions.push(...r.actions);
  }
  return { state, actions, view: flowView(state, facts) };
}

describe('the intro', () => {
  it('offers Skip intro during it, unless switched off', () => {
    expect(run([{ t: 70 }]).view.intro).toEqual({ kind: 'skip', to: 120, part: 'intro' });
    expect(run([{ t: 30 }]).view.intro).toBeNull();
    expect(run([{ t: 70, skipIntro: 'off' }]).view.intro).toBeNull();
  });

  it('skips by itself only when playing on, once, with a way back for 8 seconds', () => {
    expect(run([{ t: 70, skipIntro: 'auto' }]).actions).toEqual([]); // opened fresh: watch it
    const r = run([{ t: 70, skipIntro: 'auto', continued: true, nowMs: 1000 }]);
    expect(r.actions).toEqual([{ type: 'seek', to: 120 }]);
    expect(r.view.intro).toEqual({ kind: 'watch', to: 60, part: 'intro' });
    const back = watchIntro(r.state);
    expect(back.actions).toEqual([{ type: 'seek', to: 60 }]);
    // Back at the intro after "Watch intro": no second automatic skip.
    expect(stepFlow(back.state, { ...episode, t: 70, skipIntro: 'auto', continued: true, nowMs: 2000 }).actions).toEqual([]);
    const later = run([{ t: 70, skipIntro: 'auto', continued: true, nowMs: 1000 }, { t: 125, nowMs: 9000 }]);
    expect(later.view.intro).toBeNull();
  });

  it('offers Skip recap during a recap, then Skip intro at the intro (D9)', () => {
    const withRecap = { ...episode, recap: { start: 0, end: 30 }, intro: { start: 170, end: 178 } };
    expect(run([{ t: 10 }], withRecap).view.intro).toEqual({ kind: 'skip', to: 30, part: 'recap' });
    expect(run([{ t: 172 }], withRecap).view.intro).toEqual({ kind: 'skip', to: 178, part: 'intro' });
    expect(run([{ t: 60 }], withRecap).view.intro).toBeNull();
  });

  it('skips a recap by itself when playing on, with a way back to it', () => {
    const withRecap = { ...episode, recap: { start: 0, end: 30 }, intro: { start: 170, end: 178 } };
    const r = run([{ t: 1, skipIntro: 'auto', continued: true, nowMs: 1000 }], withRecap);
    expect(r.actions).toEqual([{ type: 'seek', to: 30 }]);
    expect(r.view.intro).toEqual({ kind: 'watch', to: 0, part: 'recap' });
    // The intro later is still skipped by itself too.
    const on = run([{ t: 1, skipIntro: 'auto', continued: true, nowMs: 1000 }, { t: 171, nowMs: 200_000 }], withRecap);
    expect(on.actions).toEqual([{ type: 'seek', to: 30 }, { type: 'seek', to: 178 }]);
  });
});

describe('Up Next', () => {
  it('appears at the credits and counts down from 10, then plays on', () => {
    expect(run([{ t: 1400 }]).view.upNext).toBeNull();
    const r = run([{ t: 1440, nowMs: 0 }, { t: 1443, nowMs: 3000 }]);
    expect(r.view.upNext).toEqual({ countdown: 7 });
    expect(r.view.intro).toBeNull();
    const done = run([{ t: 1440, nowMs: 0 }, { t: 1450, nowMs: 10_000 }, { t: 1451, nowMs: 11_000 }]);
    expect(done.actions).toEqual([{ type: 'next' }]); // once
  });

  it('only offers the next film of a collection, and plays on in a playlist', () => {
    const film = { ...episode, next: { kind: 'movie' } };
    const r = run([{ t: 1440 }, { t: 1500, nowMs: 60_000, ended: true }], film);
    expect(r.view.upNext).toEqual({ countdown: null });
    expect(r.actions).toEqual([]);
    expect(run([{ t: 1440 }, { nowMs: 10_000 }], { ...film, inPlaylist: true }).actions).toEqual([{ type: 'next' }]);
  });

  it('waits for the last scene in the credits', () => {
    const credits = { start: 1400, scenes: [{ start: 1460, end: 1480 }] };
    expect(run([{ t: 1450, credits }]).view.upNext).toBeNull();
    expect(run([{ t: 1450, credits }]).view.credits).toEqual({ label: 'Skip to after-credits scene', to: 1460 });
    expect(run([{ t: 1480, credits }]).view.upNext).not.toBeNull();
  });

  it('stays away once cancelled, even at the end', () => {
    const shown = run([{ t: 1440 }]);
    const r = run([{ t: 1499, ended: true, nowMs: 60_000 }], episode, dismissUpNext(shown.state));
    expect(r.view.upNext).toBeNull();
    expect(r.actions).toEqual([]);
  });

  it('plays on at the end without the countdown when autoplay is on', () => {
    expect(run([{ t: 1500, ended: true }], { ...episode, creditsStartS: null, durationS: 1500 }).actions).toEqual([{ type: 'next' }]);
    expect(run([{ t: 1500, ended: true, autoplayNext: false }]).actions).toEqual([]);
  });

  it('isn’t offered for short clips or the last title', () => {
    expect(run([{ t: 50, durationS: 55 }]).view.upNext).toBeNull();
    expect(run([{ t: 1490, next: null }]).view.upNext).toBeNull();
  });
});

describe('the credits', () => {
  it('hides "Skip credits" when something plays next, and seeks to the end otherwise', () => {
    const credits = { start: 1400, scenes: [] };
    expect(run([{ t: 1410, credits }]).view.credits).toBeNull();
    expect(run([{ t: 1410, credits, next: null }]).view.credits).toEqual({ label: 'Skip credits', to: 1499.5 });
  });

  it('leaves the state object alone when nothing changes', () => {
    const s = run([{ t: 10 }]).state;
    expect(stepFlow(s, { ...episode, t: 11 }).state).toBe(s);
  });
});
