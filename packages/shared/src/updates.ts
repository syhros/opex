/** Updates, shared by the server's updater and the desktop app's own. */

/** "v1.2.10" vs "1.2.9": numeric parts left to right; a pre-release sorts before its release. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const [core = '', pre = ''] = v.trim().replace(/^v/i, '').split('-', 2);
    return { nums: core.split('.').map((n) => Number.parseInt(n, 10) || 0), pre };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return Math.sign(d);
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

/**
 * Public keys (raw Ed25519, base64) that may sign a release's SHA256SUMS, as SHA256SUMS.sig.
 * SHA256SUMS alone only shows a download arrived intact: it comes from the same release, so
 * whoever can publish a release could change both. With a key here, an update is installed
 * only if its SHA256SUMS carries a signature from it, made with the private key that only the
 * release workflow holds (see tools/release/update-key.mjs). Empty: checksums only, as before.
 * Add the new key before removing an old one, so installed copies can follow a key change.
 */
export const UPDATE_SIGNING_KEYS: readonly string[] = ['UoXiM++19/EUD3YLl2rvljigxHr34Mr9T7jnPbgmK40='];

/** The hash for `file` in a SHA256SUMS listing ("<hex>  <name>" or "<hex> *<name>"). */
export function sumFor(sums: string, file: string): string | null {
  for (const line of sums.split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line.trim());
    if (m && m[2]!.trim() === file) return m[1]!.toLowerCase();
  }
  return null;
}

/**
 * The opex desktop app updating itself (Windows), for everyone who has it, admin or not: it
 * downloads and checks the new installer in the background, then installs when you choose.
 */
export interface DesktopUpdate {
  current: string;
  latest: string | null;
  state: 'idle' | 'checking' | 'downloading' | 'ready' | 'installing' | 'error';
  error: string | null;
  notesUrl: string | null;
}

/** `window.opexUpdate`, from the desktop app's preload (every page). */
export interface OpexUpdateBridge {
  status(): Promise<DesktopUpdate>;
  check(): Promise<DesktopUpdate>;
  /** Close opex, update it and open it again where you were. */
  install(): Promise<void>;
  onChange(listener: (u: DesktopUpdate) => void): () => void;
}
