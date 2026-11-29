import { FolderOpen } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import { toast } from '@/lib/toast';
import { useMoveCache, useStorage } from '@/queries/admin';
import { FolderBrowser } from '@/components/LibraryForm';
import { ProgressBar } from '@/components/media/Bits';
import { Button } from '@/components/ui/Button';
import { SettingRow } from '@/components/ui/Controls';
import { ErrorState, Skeleton } from '@/components/ui/States';

const group = 'mb-6 divide-y divide-line-1 rounded-lg border border-line-2 bg-bg-1 px-4';
const h = 'mb-2 text-sm font-semibold uppercase tracking-wide text-fg-2';

function Where({ path, free }: { path: string; free: number | null }) {
  return (
    <>
      <code className="break-all text-fg-1">{path}</code>
      {free !== null ? <span className="text-fg-3"> · {formatBytes(free)} free</span> : null}
    </>
  );
}

/**
 * Admin → Settings → Storage. Not part of the settings form: moving the cache starts straight
 * away and runs in the background, with its progress shown here.
 */
export function StorageSection() {
  const q = useStorage();
  const move = useMoveCache();
  const [browsing, setBrowsing] = useState(false);
  const [path, setPath] = useState('');
  const state = q.data?.move.state;
  const prev = useRef(state);

  // Say how a move ended once, when the state changes (not on every load).
  useEffect(() => {
    if (prev.current === 'moving' && state === 'done') toast({ title: 'Cache moved', variant: 'success' });
    if (prev.current === 'moving' && state === 'error') toast({ title: 'The cache wasn’t moved', description: q.data?.move.message ?? undefined, variant: 'error' });
    prev.current = state;
  }, [state, q.data?.move.message]);

  if (q.isPending) return <Skeleton className="h-40" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const s = q.data;
  const moving = s.move.state === 'moving';
  const start = (to: string | null) =>
    move.mutate(to, {
      onSuccess: () => setPath(''),
      onError: (err) => toast({ title: 'Can’t move the cache', description: errorMessage(err), variant: 'error' }),
    });

  return (
    <section aria-labelledby="storage-h" data-testid="storage">
      <h2 id="storage-h" className={h}>
        Storage
      </h2>
      <div className={group}>
        <SettingRow
          title="Data folder"
          description={
            <>
              The library database and artwork: <Where path={s.dataDir} free={s.dataFreeBytes} />
              <br />
              {s.managedByTray
                ? 'To move it, right-click the opex icon by the clock, choose Settings… and pick a new folder. opex copies your library there and restarts.'
                : 'To move it, stop opex, move the folder and point DATA_DIR at the new place.'}
            </>
          }
        >
          <span />
        </SettingRow>
        <div className="py-3.5">
          <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
            <div className="min-w-0 flex-1 basis-52">
              <label htmlFor="cache-path" className="block text-base font-medium">
                Cache folder
              </label>
              <p className="text-sm text-fg-2">
                Timeline thumbnails, resized images and transcodes: <Where path={s.cacheDir} free={s.cacheFreeBytes} />
                <br />
                Everything here can be rebuilt. Put it on a different drive from your media so making thumbnails doesn’t slow
                down reading the films.
              </p>
            </div>
          </div>
          {moving ? (
            <div className="mt-3 space-y-1.5" aria-live="polite">
              <ProgressBar value={s.move.totalBytes ? s.move.copiedBytes / s.move.totalBytes : 0} className="h-1.5 bg-bg-3" label="Moving the cache" />
              <p className="text-sm text-fg-2">
                {s.move.message ?? 'Moving'}… {formatBytes(s.move.copiedBytes)} of {formatBytes(s.move.totalBytes)}. Thumbnail jobs
                wait until it’s done.
              </p>
            </div>
          ) : (
            <form
              className="mt-3 flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (path.trim()) start(path.trim());
              }}
            >
              <input
                id="cache-path"
                className="field min-w-0 flex-1 basis-64"
                placeholder="New folder, e.g. D:\opex-cache"
                value={path}
                onChange={(e) => setPath(e.target.value)}
              />
              <Button type="button" icon={<FolderOpen />} onClick={() => setBrowsing(true)}>
                Browse
              </Button>
              <Button type="submit" variant="primary" disabled={!path.trim()} loading={move.isPending}>
                Move cache
              </Button>
              {s.customCache ? (
                <Button type="button" variant="ghost" disabled={move.isPending} onClick={() => start(null)}>
                  Use the default
                </Button>
              ) : null}
            </form>
          )}
          {s.move.state === 'error' && s.move.message ? <p className="mt-2 text-sm text-danger">{s.move.message}</p> : null}
        </div>
      </div>
      <FolderBrowser open={browsing} onOpenChange={setBrowsing} onPick={(p) => setPath(p)} />
    </section>
  );
}
