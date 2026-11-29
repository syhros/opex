/**
 * One executable, two apps:
 *   opex.exe            the opex Player (main.ts): the web UI with mpv playback
 *   opex.exe --server   opex Server (server-tray.ts): runs the bundled server from the tray
 * Each is only loaded when chosen, so the Player's start-up code never runs in the server.
 */
import path from 'node:path';
import type * as ServerTray from './server-tray';

if (process.argv.includes('--server')) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  (require('./server-tray') as typeof ServerTray).runServerTray(path.join(__dirname, '..', 'assets'));
} else {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('./main');
}
