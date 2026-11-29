import { Writable } from 'node:stream';
import pino, { type Logger } from 'pino';
import type { LogEntry } from '@opex/shared';

/** In-memory ring buffer feeding the admin log viewer. */
export class LogRing {
  private buf: LogEntry[] = [];
  constructor(private readonly max = 2000) {}
  push(e: LogEntry): void {
    this.buf.push(e);
    if (this.buf.length > this.max) this.buf.splice(0, this.buf.length - this.max);
  }
  list(opts: { level?: string; limit?: number; q?: string } = {}): LogEntry[] {
    const order = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'];
    const minIdx = opts.level ? order.indexOf(opts.level) : 0;
    let out = this.buf.filter((e) => order.indexOf(e.level) >= minIdx);
    if (opts.q) {
      const q = opts.q.toLowerCase();
      out = out.filter((e) => e.msg.toLowerCase().includes(q) || JSON.stringify(e.context ?? {}).toLowerCase().includes(q));
    }
    return out.slice(-(opts.limit ?? 500)).reverse();
  }
}

const LEVELS: Record<number, string> = { 10: 'trace', 20: 'debug', 30: 'info', 40: 'warn', 50: 'error', 60: 'fatal' };

export function createLogger(level: string, pretty: boolean): { logger: Logger; ring: LogRing } {
  const ring = new LogRing();
  const ringStream = new Writable({
    write(chunk: Buffer, _enc, cb) {
      try {
        for (const line of chunk.toString('utf8').split('\n')) {
          if (!line.trim()) continue;
          const o = JSON.parse(line) as Record<string, unknown>;
          const { time, level: lvl, msg, pid: _pid, hostname: _h, ...rest } = o;
          ring.push({
            time: new Date(typeof time === 'number' ? time : Date.now()).toISOString(),
            level: LEVELS[lvl as number] ?? String(lvl),
            msg: String(msg ?? ''),
            context: Object.keys(rest).length ? rest : undefined,
          });
        }
      } catch {
        // ignore malformed lines
      }
      cb();
    },
  });
  const streams: pino.StreamEntry[] = [{ level: 'debug', stream: ringStream }];
  if (pretty) {
    streams.push({
      level: level as pino.Level,
      stream: pino.transport({ target: 'pino-pretty', options: { colorize: true, translateTime: 'HH:MM:ss' } }),
    });
  } else {
    streams.push({ level: level as pino.Level, stream: process.stdout });
  }
  const logger = pino({ level: 'debug', base: undefined }, pino.multistream(streams));
  return { logger, ring };
}
