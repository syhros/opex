import { PlexService } from './services/plex';
import { ImportService } from './services/imports';
import { UpdateService } from './services/updates';
import { BackupService, applyStagedRestore } from './services/backups';
import { UsageService } from './services/usage';
import fs from 'node:fs';
import { buildApp } from './app';
import { AuthService } from './auth/auth';
import { loadConfig } from './config';
import type { Ctx } from './context';
import { openDb } from './db';
import { LibraryService } from './library/service';
import { createLogger } from './logger';
import { HwService } from './playback/hw';
import { OfflineService } from './offline/service';
import { PlaybackManager } from './playback/manager';
import { EventBus } from './services/events';
import { DISK_HEAVY_JOBS, JobQueue } from './services/jobs';
import { registerSubtitleCheck } from './services/subtitleCheck';
import { registerFileCheck } from './services/fileCheck';
import { registerSubtitleSync } from './services/seriesSubtitleSync';
import { PartyService } from './services/party';
import { SettingsService } from './services/settings';
import { adoptWantedTitles } from './services/watchlist';
import { DownloadService } from './downloads/service';
import { SharingService } from './federation/sharing';

export async function createContext(overrides: Parameters<typeof loadConfig>[0] = {}): Promise<Ctx> {
  const config = loadConfig(overrides);
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(config.cacheDir, { recursive: true });
  const { logger, ring } = createLogger(config.logLevel, config.env === 'development' && process.stdout.isTTY);
  for (const warning of config.trustedProxyWarnings) logger.warn(warning);
  // A restore staged before the restart goes in place before the database opens.
  if (config.dbPath !== ':memory:') applyStagedRestore(config.dbPath, logger);
  const db = openDb(config.dbPath);
  const events = new EventBus();
  const settings = new SettingsService(db, config.tmdbApiKey);
  const jobs = new JobQueue(db, logger.child({ mod: 'jobs' }), events);
  const auth = new AuthService(db, config, settings);
  const partial = {
    config,
    db,
    log: logger,
    logRing: ring,
    events,
    settings,
    jobs,
    auth,
    startedAt: Date.now(),
  } as Ctx;
  partial.hw = new HwService(partial);
  partial.playback = new PlaybackManager(partial);
  const heavy: readonly string[] = DISK_HEAVY_JOBS;
  jobs.setGate((type) => heavy.includes(type) && partial.playback.isBusy());
  partial.library = new LibraryService(partial);
  partial.downloads = new DownloadService(partial);
  partial.sharing = new SharingService(partial, () => partial.config.port);
  partial.plex = new PlexService(partial);
  partial.imports = new ImportService(partial);
  partial.updates = new UpdateService(partial);
  partial.party = new PartyService(partial);
  partial.backups = new BackupService(partial);
  partial.usage = new UsageService(partial);
  partial.offline = new OfflineService(partial);
  registerSubtitleSync(partial);
  registerSubtitleCheck(partial);
  registerFileCheck(partial);
  return partial;
}

export const RESTART_EXIT_CODE = 75;

export async function start(): Promise<void> {
  const ctx = await createContext();
  const app = await buildApp(ctx);
  if (ctx.config.workers) {
    ctx.library.registerJobs();
    ctx.playback.start();
    ctx.jobs.start();
    // An admin paused the queue before the restart: keep it paused.
    if (ctx.settings.getValue<boolean>('jobs.paused')) ctx.jobs.pause();
    ctx.library.start();
    ctx.downloads.start();
    ctx.offline.start();
    ctx.updates.start();
    ctx.backups.start();
    ctx.usage.start();
    // Watchlisted titles that reached a library while opex wasn't looking.
    const adopted = adoptWantedTitles(ctx);
    if (adopted) ctx.log.info({ adopted }, 'watchlisted titles now in the library');
    void ctx.hw.probe().catch((err: unknown) => ctx.log.warn({ err }, 'hardware probe failed'));
  }
  ctx.usage.watch(app.server);
  await app.listen({ host: ctx.config.host, port: ctx.config.port });
  // How friends' servers reach this one (Tailscale Funnel or a router port), if set up.
  void ctx.sharing.start();
  ctx.log.info(
    { port: ctx.config.port, data: ctx.config.dataDir, ffmpeg: ctx.config.ffmpegPath, web: ctx.config.webDist },
    'opex listening',
  );

  let closing = false;
  const shutdown = async (signal: string, code = 0) => {
    if (closing) return;
    closing = true;
    ctx.log.info({ signal }, 'shutting down');
    ctx.backups.stop();
    ctx.usage.stop();
    await ctx.playback.stop();
    ctx.offline.stop();
    ctx.updates.stop();
    ctx.party.stop();
    await ctx.sharing.stop().catch(() => undefined);
    ctx.downloads.stop();
    await ctx.library.stop();
    await ctx.jobs.stop();
    await app.close();
    ctx.db.$client.close();
    process.exit(code);
  };
  // Exit code 75 asks whatever runs opex to start it again: the desktop tray does, as do
  // Docker (restart: unless-stopped) and the systemd unit (Restart=on-failure).
  ctx.requestRestart = () => void shutdown('restart', RESTART_EXIT_CODE);
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  // Windows can't deliver SIGTERM to a child process, so the desktop tray that runs the server
  // asks over its IPC channel instead.
  if (process.send) {
    process.on('message', (msg) => {
      if (msg === 'shutdown') void shutdown('ipc');
    });
    process.on('disconnect', () => void shutdown('parent exited'));
  }
}

const isMain = process.argv[1] && /index\.(t|j)s$/.test(process.argv[1]);
if (isMain) {
  start().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
}
