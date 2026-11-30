import { registerSW } from 'virtual:pwa-register';
import { toast } from '@/lib/toast';

/** How often an open page asks the server whether a newer version is installed. */
const CHECK_EVERY_MS = 60_000;

/**
 * Playing something (from the server or a download): a reload would stop it, so an update waits
 * until the player closes. Downloads don't hold it up: they carry on from the last piece.
 */
const watching = () => /^\/(offline\/)?watch(\/|$)/.test(location.pathname);

/**
 * A new version (after an install or update of the server) is applied by itself: the page
 * reloads straight away, or as soon as the player is closed if something is playing.
 */
export function registerServiceWorker(): void {
  let waiting: ReturnType<typeof setInterval> | null = null;
  const update = registerSW({
    immediate: true,
    onNeedRefresh() {
      if (!watching()) {
        void update(true);
        return;
      }
      toast({ title: 'A new version of opex is ready', description: 'It will load when you stop watching.', durationMs: 8_000 });
      if (waiting) return;
      waiting = setInterval(() => {
        if (watching()) return;
        if (waiting) clearInterval(waiting);
        waiting = null;
        void update(true);
      }, 1_000);
    },
    onRegisteredSW(_url, registration) {
      if (!registration) return;
      const check = () => {
        if (navigator.onLine) void registration.update().catch(() => undefined);
      };
      setInterval(check, CHECK_EVERY_MS);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') check();
      });
      window.addEventListener('focus', check);
      window.addEventListener('online', check);
    },
    onRegisterError(err: unknown) {
      console.warn('[sw] registration failed', err);
    },
  });
}
