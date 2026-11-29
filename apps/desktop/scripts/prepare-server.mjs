#!/usr/bin/env node
// Puts the opex server and web app into apps/desktop/vendor/ for the installer:
//   vendor/server   the server build with its production dependencies (flat node_modules)
//   vendor/web      the web app build
// Run from anywhere: `pnpm --filter @opex/desktop prepare-server`. Native modules are prebuilt
// for Node 22, which is the Node bundled by fetch-vendor.ps1 (same ABI).
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.resolve(desktop, '..', '..');
const vendor = path.join(desktop, 'vendor');
const run = (cmd) => execSync(cmd, { cwd: root, stdio: 'inherit' });

const nodeMajor = Number(process.versions.node.split('.')[0]);
if (nodeMajor !== 22) throw new Error(`Build with Node 22 (this is ${process.version}): native modules must match the bundled Node 22.`);

run('pnpm --filter @opex/web build');
run('pnpm --filter @opex/server build');

const serverOut = path.join(vendor, 'server');
fs.rmSync(serverOut, { recursive: true, force: true });
// Absolute path on the repo's own drive: pnpm's hoisted deploy mangles a path on another drive.
run(`pnpm --filter @opex/server deploy --prod --config.node-linker=hoisted "${serverOut}"`);
for (const extra of ['src', 'test', 'tsconfig.json', 'tsup.config.ts', 'vitest.config.ts', 'drizzle.config.ts']) {
  fs.rmSync(path.join(serverOut, extra), { recursive: true, force: true });
}

const webOut = path.join(vendor, 'web');
fs.rmSync(webOut, { recursive: true, force: true });
fs.cpSync(path.join(root, 'apps', 'web', 'dist'), webOut, { recursive: true });

for (const f of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) fs.copyFileSync(path.join(root, f), path.join(vendor, f));

const must = [path.join(serverOut, 'dist', 'index.js'), path.join(serverOut, 'drizzle'), path.join(serverOut, 'node_modules', 'better-sqlite3'), path.join(webOut, 'index.html')];
const missing = must.filter((p) => !fs.existsSync(p));
if (missing.length) throw new Error(`prepare-server: missing ${missing.join(', ')}`);
console.log(`server and web app ready in ${vendor}`);
