import { describe, expect, it } from 'vitest';
import { sumsSignedBy } from './releases';

const b64 = (bytes: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(bytes)));

describe('SHA256SUMS signatures', () => {
  it('accepts only a valid Ed25519 signature by a listed key', async () => {
    const k = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
    const pub = b64(await crypto.subtle.exportKey('raw', k.publicKey));
    const data = new TextEncoder().encode('abc  opex-Setup-1.0.0.exe\n');
    const good = b64(await crypto.subtle.sign({ name: 'Ed25519' }, k.privateKey, data));
    expect(await sumsSignedBy(data, good, [pub])).toBe(true);
    expect(await sumsSignedBy(new TextEncoder().encode('abd  opex-Setup-1.0.0.exe\n'), good, [pub])).toBe(false);
    expect(await sumsSignedBy(data, good, [])).toBe(false);
    expect(await sumsSignedBy(data, good, ['bm90IGEga2V5', 'not base64!', pub])).toBe(true);
    expect(await sumsSignedBy(data, '', [pub])).toBe(false);
  });
});
