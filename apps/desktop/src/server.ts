/** Reaching the opex server, and starting opex Server on this PC when asked to. */
import { spawn } from 'node:child_process';

export async function serverHealthy(serverUrl: string, timeoutMs = 2500): Promise<boolean> {
  try {
    const res = await fetch(`${serverUrl}/api/health`, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch {
    return false;
  }
}

/** Only a server on this PC can be started from here. */
export function isLocalServer(serverUrl: string): boolean {
  const host = new URL(serverUrl).hostname;
  return host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1';
}

/** The command line that starts opex Server: this same executable with --server. */
export function serverTrayCommand(execPath: string, packaged: boolean, appPath: string): [string, string[]] {
  return [execPath, packaged ? ['--server'] : [appPath, '--server']];
}

/** Start opex Server (the tray) detached; it keeps running after the Player quits. */
export function launchServerTray(execPath: string, packaged: boolean, appPath: string): void {
  const [cmd, args] = serverTrayCommand(execPath, packaged, appPath);
  // --background: if a server tray is already running, it carries on quietly (no browser tab).
  spawn(cmd, [...args, '--background'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

export async function waitForServer(serverUrl: string, timeoutMs: number, onTick?: () => void): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await serverHealthy(serverUrl, 1500)) return true;
    onTick?.();
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}
