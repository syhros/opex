import os from 'node:os';
import type { ChildProcess } from 'node:child_process';

/**
 * Run a background ffmpeg below normal priority, so thumbnails and intro detection never
 * slow down pages or playback (on Windows this also lowers the process's I/O priority class).
 */
export function lowPriority<T extends ChildProcess>(child: T): T {
  if (child.pid) {
    try {
      os.setPriority(child.pid, os.constants.priority.PRIORITY_LOW);
    } catch {
      /* already gone, or not allowed: it still works at normal priority */
    }
  }
  return child;
}
