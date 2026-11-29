/**
 * Minimal `HTMLVideoElement.requestVideoFrameCallback` fallback for the styled-subtitle renderer.
 * Every current browser has the real API; this only keeps old ones rendering, by calling back on
 * animation frames with the video's current time. It replaces a GPL-licensed polyfill that the
 * renderer would otherwise pull into the bundle (vite.config.ts aliases `rvfc-polyfill` here).
 */
type Callback = (now: number, meta: { mediaTime: number; presentedFrames: number; width: number; height: number }) => void;

const proto = typeof HTMLVideoElement !== 'undefined' ? (HTMLVideoElement.prototype as HTMLVideoElement & Record<string, unknown>) : null;

if (proto && !('requestVideoFrameCallback' in proto) && typeof requestAnimationFrame === 'function') {
  const frames = new WeakMap<HTMLVideoElement, number>();
  Object.assign(proto, {
    requestVideoFrameCallback(this: HTMLVideoElement, cb: Callback): number {
      return requestAnimationFrame((now) => {
        const n = (frames.get(this) ?? 0) + 1;
        frames.set(this, n);
        cb(now, { mediaTime: this.currentTime, presentedFrames: n, width: this.videoWidth, height: this.videoHeight });
      });
    },
    cancelVideoFrameCallback(handle: number): void {
      cancelAnimationFrame(handle);
    },
  });
}

export {};
