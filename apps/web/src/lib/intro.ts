/** The episode the player moved on to by itself or by next/previous (not opened fresh). */
let continued: number | null = null;
export function markContinued(itemId: number | null): void {
  continued = itemId;
}
export function wasContinued(itemId: number): boolean {
  return continued === itemId;
}

/** Whether to offer "Skip intro" at time `t` (not in the last second, where skipping is moot). */
export function showSkipIntro(intro: { start: number; end: number } | null | undefined, t: number): boolean {
  return !!intro && intro.end - intro.start >= 5 && t >= intro.start && t < intro.end - 1;
}
