#!/usr/bin/env node
// Signs a release's SHA256SUMS as SHA256SUMS.sig (the release workflow runs this):
//   OPEX_UPDATE_SIGNING_KEY="$(cat key.pem)" node tools/release/sign-sums.mjs dist/SHA256SUMS
// It fails the release when installed copies would refuse it: the app lists signing keys but
// the secret is missing, or the secret isn't one of the listed keys.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const file = process.argv[2];
if (!file) {
  console.error('usage: sign-sums.mjs <SHA256SUMS>');
  process.exit(2);
}
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const source = fs.readFileSync(path.join(root, 'packages', 'shared', 'src', 'releases.ts'), 'utf8');
const list = /UPDATE_SIGNING_KEYS:\s*readonly string\[\]\s*=\s*\[([^\]]*)\]/.exec(source);
if (!list) {
  console.error('Could not find UPDATE_SIGNING_KEYS in packages/shared/src/releases.ts');
  process.exit(1);
}
const expected = [...list[1].matchAll(/'([A-Za-z0-9+/=]+)'/g)].map((m) => m[1]);

const pem = process.env.OPEX_UPDATE_SIGNING_KEY ?? '';
if (!pem.trim()) {
  if (expected.length) {
    console.error('::error::opex only installs signed updates, but the OPEX_UPDATE_SIGNING_KEY secret is not set.');
    process.exit(1);
  }
  console.log('::warning::OPEX_UPDATE_SIGNING_KEY is not set: this release is not signed (checksums only).');
  process.exit(0);
}
const key = crypto.createPrivateKey(pem);
const sums = fs.readFileSync(file);
const sig = crypto.sign(null, sums, key);
const pub = crypto.createPublicKey(key).export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
if (expected.length && !expected.includes(pub)) {
  console.error(`::error::The signing key (public ${pub}) is not in UPDATE_SIGNING_KEYS, so installed copies would refuse this release.`);
  process.exit(1);
}
fs.writeFileSync(`${file}.sig`, `${sig.toString('base64')}\n`);
console.log(`Signed ${path.basename(file)} with key ${pub}`);
