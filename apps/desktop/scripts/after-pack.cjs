// electron-builder afterPack hook. extraResources never copies folders named node_modules, so
// the server's production dependencies (vendor/server/node_modules) are copied into the packed
// app here, before the installer is built from it.
/* eslint-disable @typescript-eslint/no-require-imports -- electron-builder loads hooks as CommonJS */
const fs = require('node:fs');
const path = require('node:path');

exports.default = async function afterPack(context) {
  const from = path.join(__dirname, '..', 'vendor', 'server', 'node_modules');
  const to = path.join(context.appOutDir, 'resources', 'server', 'node_modules');
  if (!fs.existsSync(from)) throw new Error(`after-pack: ${from} is missing (run prepare-server)`);
  fs.rmSync(to, { recursive: true, force: true });
  fs.cpSync(from, to, { recursive: true, dereference: true });
  const check = path.join(to, 'better-sqlite3', 'build', 'Release', 'better_sqlite3.node');
  if (!fs.existsSync(check)) throw new Error(`after-pack: ${check} did not arrive`);
  console.log(`  • after-pack: copied server node_modules into ${path.relative(process.cwd(), to)}`);
};
