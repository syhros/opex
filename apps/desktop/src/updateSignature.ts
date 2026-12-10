import crypto from 'node:crypto';
import { UPDATE_SIGNING_KEYS } from '@opex/shared';

// DER header that turns a raw 32-byte Ed25519 key into an SPKI public key.
const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex');

/** Whether `sig` (base64, from SHA256SUMS.sig) is a signature of `sums` by one of `keys`. */
export function sumsSignedBy(sums: Buffer, sig: string, keys: readonly string[] = UPDATE_SIGNING_KEYS): boolean {
  const signature = Buffer.from(sig.trim(), 'base64');
  if (signature.length !== 64) return false;
  for (const k of keys) {
    try {
      const key = crypto.createPublicKey({ key: Buffer.concat([ED25519_SPKI, Buffer.from(k, 'base64')]), format: 'der', type: 'spki' });
      if (crypto.verify(null, sums, key, signature)) return true;
    } catch {
      /* a malformed key in the list: try the next */
    }
  }
  return false;
}
