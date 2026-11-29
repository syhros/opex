// Builds opex-Setup-<version>.exe: the setup program in installer/ (C#, compiled with the .NET
// Framework compiler that ships with Windows) with electron-builder's packed app appended as a zip.
//
//   node scripts/build-installer.mjs                       release/win-unpacked → release/opex-Setup-<v>.exe
//   node scripts/build-installer.mjs --payload <dir> --out <file> [--version <v>]   (tests)
import { execFileSync } from 'node:child_process';
import { appendFileSync, copyFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const version = arg('--version') ?? JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const payload = resolve(arg('--payload') ?? join(root, 'release', 'win-unpacked'));
const out = resolve(arg('--out') ?? join(root, 'release', `opex-Setup-${version}.exe`));
const work = join(dirname(out), 'installer-build');

if (process.platform !== 'win32') throw new Error('The opex installer is built on Windows.');
if (!existsSync(join(payload, 'opex.exe')) && !arg('--payload')) throw new Error(`No packed app at ${payload}: run electron-builder first.`);

const fw = join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
const csc = join(fw, 'csc.exe');
if (!existsSync(csc)) throw new Error(`The .NET Framework compiler isn't at ${csc}.`);

rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

// 1. The program.
if (!/^\d+\.\d+\.\d+([-.][0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`Odd version: ${version}`);
const versionCs = join(work, 'Version.cs');
writeFileSync(versionCs, `namespace OpexSetup { static class Build { public const string Version = "${version}"; } }\n`);
const stub = join(work, 'setup-stub.exe');
const ref = (dll) => `/reference:${dll}`;
const cscOut = (() => {
  try {
    return execFileSync(csc, [
      '/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/utf8output', '/codepage:65001',
      `/out:${stub}`,
      `/win32icon:${join(root, 'build', 'opex-logo.ico')}`,
      `/win32manifest:${join(root, 'installer', 'setup.manifest')}`,
      `/resource:${join(root, 'installer', 'Window.xaml')},opex.Window.xaml`,
      ref(join(fw, 'WPF', 'PresentationFramework.dll')),
      ref(join(fw, 'WPF', 'PresentationCore.dll')),
      ref(join(fw, 'WPF', 'WindowsBase.dll')),
      ref(join(fw, 'System.Xaml.dll')),
      ref('System.IO.Compression.dll'),
      ref('System.IO.Compression.FileSystem.dll'),
      join(root, 'installer', 'Setup.cs'),
      versionCs,
    ], { encoding: 'utf8' });
  } catch (e) {
    throw new Error(`The setup program didn't compile:\n${e.stdout ?? ''}${e.stderr ?? ''}`);
  }
})();
if (cscOut.trim()) console.log(cscOut.trim());

// 2. The app, zipped (Windows' own zip support, which the setup program reads back).
const zip = join(work, 'payload.zip');
const ps = (s) => `'${s.replace(/'/g, "''")}'`;
console.log(`Zipping ${payload}`);
execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
  `Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::CreateFromDirectory(${ps(payload)}, ${ps(zip)}, 'Optimal', $false)`],
  { stdio: 'inherit' });

// 3. program + zip + zip length + marker.
mkdirSync(dirname(out), { recursive: true });
const zipLen = statSync(zip).size;
const trailer = Buffer.alloc(16);
trailer.writeBigInt64LE(BigInt(zipLen), 0);
trailer.write('OPEXPAY1', 8, 'ascii');
copyFileSync(stub, out);
await pipeline(createReadStream(zip), createWriteStream(out, { flags: 'a' }));
appendFileSync(out, trailer);
rmSync(work, { recursive: true, force: true });

// electron-builder's NSIS installer, from before.
if (!arg('--out')) {
  for (const f of [`opex-Setup-${version}.exe.blockmap`, 'latest.yml']) rmSync(join(dirname(out), f), { force: true });
}
console.log(`${out} (${(statSync(out).size / 2 ** 20).toFixed(0)} MB)`);
