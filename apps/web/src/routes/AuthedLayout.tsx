import { useQueryClient } from '@tanstack/react-query';
import { Outlet } from '@tanstack/react-router';
import { lazy, Suspense, useEffect, useState } from 'react';
import { useStore } from '@/lib/store';
import { getDeviceId } from '@/lib/device';
import { qk } from '@/lib/queryKeys';
import { applyServerEvent, onServerEventsReconnect, subscribeServerEvents } from '@/lib/sse';
import { applyTheme } from '@/lib/theme';
import { usePrefs } from '@/queries/auth';
import { addToPlaylistStore } from '@/components/media/addToPlaylist';
import { miniPlayerStore, useLocalWatch } from '@/lib/miniPlayer';

const PlayerHost = lazy(() => import('@/routes/player/PlayerPage').then((m) => ({ default: m.PlayerHost })));
const AddToPlaylistSheet = lazy(() => import('@/components/media/AddToPlaylistSheet').then((m) => ({ default: m.AddToPlaylistSheet })));

/** Signed-in area: live SSE sync, theme from prefs, the player (full or mini), the global add-to-playlist sheet. */
export function AuthedLayout() {
  const qc = useQueryClient();
  const prefs = usePrefs();
  const addRequested = useStore(addToPlaylistStore) !== null;
  const watching = useLocalWatch() !== null;
  const mini = useStore(miniPlayerStore) !== null;
  const playing = watching || mini;
  // Load the sheet on first use, then keep it mounted (focus return + close animation).
  const [sheetLoaded, setSheetLoaded] = useState(false);
  if (addRequested && !sheetLoaded) setSheetLoaded(true);

  useEffect(() => {
    const device = getDeviceId();
    const unsub = subscribeServerEvents((e) => applyServerEvent(qc, e, device));
    const unre = onServerEventsReconnect(() => {
      // Events may have been missed while disconnected.
      void qc.invalidateQueries({ queryKey: qk.continue });
      void qc.invalidateQueries({ queryKey: qk.home });
      void qc.invalidateQueries({ queryKey: ['item'] });
    });
    return () => {
      unsub();
      unre();
    };
  }, [qc]);

  useEffect(() => applyTheme(prefs.theme), [prefs.theme]);

  return (
    <>
      {/* The pages (the desktop app's mini player cuts a hole in this for its picture). */}
      <div data-app-content>
        <Outlet />
      </div>
      {playing ? (
        <Suspense fallback={null}>
          <PlayerHost />
        </Suspense>
      ) : null}
      {sheetLoaded ? (
        <Suspense fallback={null}>
          <AddToPlaylistSheet />
        </Suspense>
      ) : null}
    </>
  );
}
