/** Stable per-browser device id (lets the client ignore SSE echoes of its own progress). */
const KEY = 'opex.deviceId';
let cached: string | null = null;

function randomId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `d-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function getDeviceId(): string {
  if (cached) return cached;
  try {
    const existing = localStorage.getItem(KEY);
    if (existing) {
      cached = existing;
      return existing;
    }
    const id = randomId();
    localStorage.setItem(KEY, id);
    cached = id;
    return id;
  } catch {
    cached = randomId();
    return cached;
  }
}
