import { EventEmitter } from 'node:events';
import type { ServerEvent } from '@opex/shared';

/**
 * In-process pub/sub for SSE. Events are scoped to a user id, or broadcast
 * (userId = null) for library-wide things like scans.
 */
export class EventBus {
  private emitter = new EventEmitter();
  constructor() {
    this.emitter.setMaxListeners(1000);
  }
  publish(userId: number | null, event: ServerEvent): void {
    this.emitter.emit('event', { userId, event });
  }
  broadcast(event: ServerEvent): void {
    this.publish(null, event);
  }
  subscribe(userId: number, fn: (e: ServerEvent) => void): () => void {
    const handler = (m: { userId: number | null; event: ServerEvent }) => {
      if (m.userId === null || m.userId === userId) fn(m.event);
    };
    this.emitter.on('event', handler);
    return () => this.emitter.off('event', handler);
  }
  /** Internal (server-side) listeners, e.g. playback reacting to file changes. */
  onAny(fn: (m: { userId: number | null; event: ServerEvent }) => void): () => void {
    this.emitter.on('event', fn);
    return () => this.emitter.off('event', fn);
  }
}
