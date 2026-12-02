import type { Logger } from 'pino';
import type { AuthService } from './auth/auth';
import type { Config } from './config';
import type { DB } from './db';
import type { LogRing } from './logger';
import type { EventBus } from './services/events';
import type { JobQueue } from './services/jobs';
import type { SettingsService } from './services/settings';
import type { PlaybackManager } from './playback/manager';
import type { HwService } from './playback/hw';
import type { LibraryService } from './library/service';
import type { DownloadService } from './downloads/service';
import type { SharingService } from './federation/sharing';
import type { PlexService } from './services/plex';
import type { ImportService } from './services/imports';
import type { UpdateService } from './services/updates';
import type { PartyService } from './services/party';
import type { OfflineService } from './offline/service';
import type { BackupService } from './services/backups';
import type { UsageService } from './services/usage';

/** Dependency container handed to every route module and service. */
export interface Ctx {
  config: Config;
  db: DB;
  log: Logger;
  logRing: LogRing;
  events: EventBus;
  settings: SettingsService;
  jobs: JobQueue;
  auth: AuthService;
  hw: HwService;
  playback: PlaybackManager;
  library: LibraryService;
  downloads: DownloadService;
  offline: OfflineService;
  sharing: SharingService;
  plex: PlexService;
  imports: ImportService;
  updates: UpdateService;
  party: PartyService;
  backups: BackupService;
  /** Resource usage samples (Settings → Server → Usage); prunes its own history. */
  usage: UsageService;
  /** Restart the server (set when it runs for real; installed copies are started again by their host). */
  requestRestart?: () => void;
  startedAt: number;
}
