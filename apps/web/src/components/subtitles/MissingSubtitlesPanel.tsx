/**
 * Admin → Settings → OpenSubtitles → Find missing: search OpenSubtitles (free) for every film
 * and episode without a subtitle in your languages, list the best match of each (all picked),
 * and download the ones you keep. Downloads past the daily limit wait for the next day.
 */
import { Search } from 'lucide-react';
import { useState } from 'react';
import type { MissingScanEntry } from '@opex/shared';
import { errorMessage } from '@/lib/api';
import { plural } from '@/lib/format';
import { toast } from '@/lib/toast';
import { useCancelMissingScan, useDownloadPicks, useMissingScan, useStartMissingScan } from '@/queries/subtitles';
import { Button } from '@/components/ui/Button';
import { Switch } from '@/components/ui/Controls';
import { Sheet } from '@/components/ui/Sheet';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/States';
import { MatchPicker } from './SubtitleBits';

export function MissingSubtitlesPanel({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const scan = useMissingScan('all', open);
  const start = useStartMissingScan();
  const cancel = useCancelMissingScan();
  const picks = useDownloadPicks();
  const [retryNone, setRetryNone] = useState(false);
  const st = scan.data;
  const begin = () => start.mutate({ retryNone }, { onError: (e) => toast({ title: 'Couldn’t start the search', description: errorMessage(e), variant: 'error' }) });
  const download = (entries: MissingScanEntry[]) =>
    picks.mutate(
      { picks: entries.map((e) => ({ fileId: e.fileId, language: e.language, subtitleId: e.match!.subtitleId, osFileId: e.match!.osFileId, release: e.match!.release || undefined, hearingImpaired: e.match!.hearingImpaired, fps: e.match!.fps ?? undefined })) },
      {
        onSuccess: (r) => toast({ title: `Downloading ${plural(r.queued, 'subtitle')}`, description: 'Follow them under Admin → Dashboard → Jobs.', variant: 'success' }),
        onError: (e) => toast({ title: 'Couldn’t queue the downloads', description: errorMessage(e), variant: 'error' }),
      },
    );

  const startControls = (
    <div className="flex flex-col gap-4 rounded-md bg-bg-2 p-4">
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-sm font-medium">Search again where nothing was found before</p>
          <p className="text-xs text-fg-2">Slower; OpenSubtitles gains subtitles over time.</p>
        </div>
        <Switch label="Search again where nothing was found before" checked={retryNone} onCheckedChange={setRetryNone} />
      </div>
      <Button variant="primary" className="self-start" icon={<Search className="size-4" />} loading={start.isPending} onClick={begin} data-testid="start-missing-scan">
        {st && st.state !== 'idle' ? 'Search again' : 'Find missing subtitles'}
      </Button>
    </div>
  );

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title="Missing subtitles"
      description="Every film and episode without subtitles in your languages, with the best match on OpenSubtitles. Searching is free and downloads nothing; untick what you don’t want, then download."
      width="lg"
      testId="missing-subtitles"
    >
      {scan.isPending ? (
        <Skeleton className="h-40" />
      ) : scan.isError ? (
        <ErrorState error={scan.error} onRetry={() => void scan.refetch()} />
      ) : !st || st.state === 'idle' ? (
        startControls
      ) : st.state === 'error' ? (
        <div className="flex flex-col gap-4">
          <p className="rounded-md border border-danger/40 bg-danger/10 p-3 text-sm">{st.error}</p>
          {startControls}
        </div>
      ) : st.total === 0 ? (
        <div className="flex flex-col gap-4">
          <EmptyState title="Nothing missing">Every film and episode has subtitles in your languages{retryNone ? '' : ', or OpenSubtitles had none last time'}.</EmptyState>
          {startControls}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <MatchPicker
            status={st}
            downloading={picks.isPending}
            onDownload={download}
            footerNote="Free accounts get 20 downloads a day (VIP: 1,000). Any more wait in the queue and finish over the next days by themselves."
          />
          <div className="flex gap-2">
            {st.state === 'running' ? (
              <Button size="sm" variant="ghost" loading={cancel.isPending} onClick={() => cancel.mutate('all')}>
                Stop searching
              </Button>
            ) : (
              <Button size="sm" variant="ghost" loading={start.isPending} onClick={begin}>
                Search again
              </Button>
            )}
          </div>
        </div>
      )}
    </Sheet>
  );
}
