type Credits = { start: number; scenes: { start: number; end: number }[] } | null | undefined;

export interface CreditsSkip {
  /** Where the button goes: a scene's start, or null for "the end" (credits with nothing after). */
  to: number | null;
  label: string;
}

/**
 * During the end credits, the "skip" on offer at time `t`: to the next scene in/after the
 * credits ("after-credits scene", numbered when there are several), else past the credits.
 * null outside the credits or while a scene plays.
 */
export function creditsSkip(credits: Credits, t: number, durationS: number): CreditsSkip | null {
  if (!credits || t < credits.start || (durationS > 0 && t >= durationS - 3)) return null;
  if (credits.scenes.some((s) => t >= s.start && t < s.end)) return null;
  const i = credits.scenes.findIndex((s) => s.start > t + 1);
  if (i >= 0) {
    const n = credits.scenes.length;
    return { to: credits.scenes[i]!.start, label: n === 1 ? 'Skip to after-credits scene' : `Skip to after-credits scene ${i + 1} of ${n}` };
  }
  return { to: null, label: 'Skip credits' };
}

/** When Up Next may appear: after the last scene in the credits, else when the credits start. */
export function upNextStart(credits: Credits, creditsStartS: number | null, durationS: number): number {
  const lastScene = credits?.scenes.at(-1);
  if (lastScene) return Math.min(Math.max(lastScene.end, creditsStartS ?? 0), Math.max(0, durationS - 1));
  return creditsStartS ?? Math.max(0, durationS - 30);
}
