import type { PartyState, ScanStatus } from './api';
import type { DownloadInfo } from './downloads';

/** Server-Sent Events on GET /api/events (event name = `type`). */
export type ServerEvent =
  | {
      type: 'progress';
      itemId: number;
      positionS: number;
      durationS: number;
      watched: boolean;
      state: 'playing' | 'paused' | 'stopped' | 'seeking';
      deviceId: string | null;
    }
  | { type: 'watched'; itemIds: number[]; watched: boolean }
  | { type: 'continue-changed' }
  | { type: 'watchlist-changed'; itemId: number; inWatchlist: boolean }
  | { type: 'playlist-changed'; playlistId: number }
  | { type: 'scan'; status: ScanStatus }
  | { type: 'library-changed'; libraryId: number }
  | { type: 'item-changed'; itemId: number }
  | { type: 'job'; id: number; jobType: string; status: string; progress: number | null }
  | { type: 'stream-ended'; sessionId: string; reason: string }
  | { type: 'download'; download: DownloadInfo }
  | { type: 'download-removed'; id: number }
  | { type: 'update'; state: 'downloading' | 'ready' | 'installing' | 'error'; version: string }
  /** Watch together: the room changed (null: it closed). */
  | { type: 'party'; code: string; state: PartyState | null }
  | { type: 'hello'; serverTime: string };

export type ServerEventType = ServerEvent['type'];
