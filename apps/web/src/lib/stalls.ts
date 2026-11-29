/**
 * Counts playback stalls (`waiting` events) in a sliding window. Auto quality steps down after
 * `threshold` stalls within `windowMs`. Stalls right after a seek / load are ignored (those are
 * expected buffering, not a bandwidth problem).
 */
export class StallTracker {
  private stamps: number[] = [];
  private graceUntil = 0;

  constructor(
    readonly threshold = 3,
    readonly windowMs = 60_000,
    readonly graceMs = 4_000,
  ) {}

  /** Start a grace period (after seek, source change, start). */
  grace(now = Date.now()): void {
    this.graceUntil = now + this.graceMs;
  }

  /** Record a stall; returns true when the threshold is reached (and resets). */
  record(now = Date.now()): boolean {
    if (now < this.graceUntil) return false;
    this.stamps = this.stamps.filter((t) => now - t < this.windowMs);
    this.stamps.push(now);
    if (this.stamps.length >= this.threshold) {
      this.stamps = [];
      return true;
    }
    return false;
  }

  get count(): number {
    return this.stamps.length;
  }

  reset(): void {
    this.stamps = [];
  }
}
