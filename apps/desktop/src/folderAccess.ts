/**
 * Keeping opex Server's folders to this Windows account.
 *
 * A folder under the user's profile is private to them already. One elsewhere (D:\Media\opex-data)
 * inherits its drive's permissions, and on a second drive those usually let every account on
 * the PC read and change it: the database with everyone's sign-ins, and the setup code. This
 * cuts it off from the drive and grants only this account, SYSTEM and Administrators.
 */
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const SYSTEM32 = path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');

/** Whether a folder needs locking: on Windows, local, and outside the user's profile. */
export function needsLocking(dir: string, home = os.homedir(), platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== 'win32') return false;
  const d = path.win32.resolve(dir).toLowerCase();
  // A network share has the server's own permissions; icacls there could change the share itself.
  if (d.startsWith('\\\\')) return false;
  const h = path.win32.resolve(home).toLowerCase();
  return d !== h && !d.startsWith(`${h}\\`);
}

/** The SID in `whoami /user /fo csv /nh` output ("pc\\name","S-1-5-21-…"). */
export function sidFromWhoami(out: string): string | null {
  return /"(S-1-5-[\d-]+)"/.exec(out)?.[1] ?? null;
}

/** Whether `icacls <dir>` shows permissions still inherited from the drive. */
export function inheritsFromParent(icaclsOut: string): boolean {
  return /\(I\)/.test(icaclsOut);
}

export function lockArgs(dir: string, sid: string): string[] {
  const full = '(OI)(CI)F';
  return [dir, '/inheritance:r', '/grant:r', `*${sid}:${full}`, '/grant:r', `*S-1-5-18:${full}`, '/grant:r', `*S-1-5-32-544:${full}`, '/q'];
}

const run = (exe: string, args: string[]) =>
  new Promise<string>((resolve, reject) =>
    execFile(path.win32.join(SYSTEM32, exe), args, { windowsHide: true, timeout: 120_000 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout)))),
  );

const done = new Set<string>();

/**
 * Lock a folder to this account, once per run, if it is still open to the drive. Failures are
 * reported, not thrown: opex works either way, and a folder the user set up themselves may be
 * one they can't change permissions on.
 */
export async function lockToThisAccount(dir: string, say: (line: string) => void): Promise<void> {
  const key = path.win32.resolve(dir).toLowerCase();
  if (done.has(key) || !needsLocking(dir)) return;
  done.add(key);
  try {
    if (!inheritsFromParent(await run('icacls.exe', [dir]))) return;
    const sid = sidFromWhoami(await run('whoami.exe', ['/user', '/fo', 'csv', '/nh']));
    if (!sid) throw new Error('could not tell which account this is');
    await run('icacls.exe', lockArgs(dir, sid));
    say(`Limited ${dir} to this Windows account (it was open to every account on the PC).`);
  } catch (err) {
    say(`Couldn't limit who can open ${dir}: ${(err as Error).message}`);
  }
}
