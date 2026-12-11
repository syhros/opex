
/**
 * opex releases on GitHub, and the trust chain for installing one. The server (Windows installs)
 * and the desktop Player both update through here, so they trust a download for the same
 * reasons:
 *
 * 1. the release's `SHA256SUMS` carries a signature (`SHA256SUMS.sig`) by an opex release key,
 *    when any keys are built in (see UPDATE_SIGNING_KEYS);
 * 2. `SHA256SUMS` lists the file;
 * 3. the downloaded bytes have that hash.
 *
 * Uses Web Crypto and fetch only, so it runs in Node and Electron alike.
 */

export const RELEASE_REPO = 'syhros/opex';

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

export interface GithubRelease {
  tag_name: string;
  name?: string;
  html_url: string;
  body?: string;
  published_at?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: { name: string; browser_download_url: string; size?: number }[];
}

export interface UpdateSource {
  http?: typeof fetch;
  /** https://api.github.com, or a stand-in (OPEX_UPDATE_API, tests). */
  apiBase: string;
  userAgent: string;
  /** Keys SHA256SUMS must be signed with. Default UPDATE_SIGNING_KEYS; empty = no signature needed. */
  signingKeys?: readonly string[];
}

/** The latest release, or one by version. */
export async function fetchRelease(src: UpdateSource, version: 'latest' | string): Promise<GithubRelease> {
  const http = src.http ?? fetch;
  const url = `${src.apiBase}/repos/${RELEASE_REPO}/releases/${version === 'latest' ? 'latest' : `tags/v${version}`}`;
  const res = await http(url, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': src.userAgent }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(res.status === 404 && version === 'latest' ? 'No releases published yet' : `GitHub answered ${res.status}`);
  return (await res.json()) as GithubRelease;
}

/** A release's version, without the tag's "v". */
export const releaseVersion = (rel: Pick<GithubRelease, 'tag_name'>): string => rel.tag_name.replace(/^v/i, '');

/**
 * Download one of a release's files and return its bytes, only once the whole trust chain holds.
 * Throws an Error with a message fit to show people otherwise.
 */
export async function downloadVerified(src: UpdateSource, rel: GithubRelease, file: string): Promise<Uint8Array> {
  const version = releaseVersion(rel);
  const asset = (name: string) => rel.assets?.find((a) => a.name === name);
  const exe = asset(file);
  const sums = asset('SHA256SUMS');
  if (!exe || !sums) throw new Error(`The ${version} release has no ${exe ? 'SHA256SUMS' : file}`);
  const get = async (url: string, timeoutMs = 60_000): Promise<Uint8Array> => {
    const res = await (src.http ?? fetch)(url, { headers: { 'User-Agent': src.userAgent }, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`Download failed (${res.status})`);
    return new Uint8Array(await res.arrayBuffer());
  };
  const sumsBytes = await get(sums.browser_download_url);
  const keys = src.signingKeys ?? UPDATE_SIGNING_KEYS;
  if (keys.length) {
    const sig = asset('SHA256SUMS.sig');
    const signed = !!sig && (await sumsSignedBy(sumsBytes, new TextDecoder().decode(await get(sig.browser_download_url)), keys));
    if (!signed) throw new Error(`The ${version} release isn’t signed by opex, so it won’t be installed`);
  }
  const expected = sumFor(new TextDecoder().decode(sumsBytes), file);
  if (!expected) throw new Error(`SHA256SUMS doesn’t list ${file}`);
  const bytes = await get(exe.browser_download_url, 10 * 60_000);
  if ((await sha256Hex(bytes)) !== expected) throw new Error('The download doesn’t match its checksum, so it won’t be installed');
  return bytes;
}

/** Whether `sig` (base64, from SHA256SUMS.sig) is an Ed25519 signature of `sums` by one of `keys` (raw, base64). */
export async function sumsSignedBy(sums: Uint8Array, sig: string, keys: readonly string[]): Promise<boolean> {
  const signature = fromBase64(sig.trim());
  if (signature?.length !== 64) return false;
  for (const k of keys) {
    try {
      const raw = fromBase64(k);
      if (raw?.length !== 32) continue;
      const key = await crypto.subtle.importKey('raw', raw, { name: 'Ed25519' }, false, ['verify']);
      if (await crypto.subtle.verify({ name: 'Ed25519' }, key, signature, sums)) return true;
    } catch {
      /* a malformed key in the list: try the next */
    }
  }
  return false;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function fromBase64(s: string): Uint8Array | null {
  try {
    return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}
