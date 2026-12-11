#!/usr/bin/env node
// Makes the key pair that signs opex updates. Run once, on your own computer:
//   node tools/release/update-key.mjs
// Then:
//   1. Paste the printed public key into UPDATE_SIGNING_KEYS in packages/shared/src/releases.ts.
//   2. Add the private key file's whole contents as the repository secret
//      OPEX_UPDATE_SIGNING_KEY (GitHub → Settings → Secrets and variables → Actions).
//   3. Delete the private key file, or keep it somewhere offline. Anyone with it can sign
//      updates that every installed opex will accept.
import crypto from 'node:crypto';
import fs from 'node:fs';

const out = process.argv[2] ?? 'opex-update-signing-key.pem';
if (fs.existsSync(out)) {
  console.error(`${out} already exists; not overwriting it.`);
  process.exit(1);
}
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
fs.writeFileSync(out, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
const raw = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
console.log(`Private key written to ${out} (add it as the OPEX_UPDATE_SIGNING_KEY secret, then remove it).`);
console.log(`Public key for UPDATE_SIGNING_KEYS: '${raw}'`);
