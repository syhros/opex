/** "Test speed" for a friend's server: download speed and latency, and what quality that allows. */
import type { SpeedTestResult } from '@opex/shared';
import { Gauge } from 'lucide-react';
import { errorMessage } from '@/lib/api';
import { useSpeedTest } from '@/queries/friends';
import { Button } from '@/components/ui/Button';

/** What a measured speed is good for (with headroom: streams need more than their average). */
export function speedVerdict(mbps: number): string {
  if (mbps >= 60) return 'Enough for original quality, even 4K';
  if (mbps >= 25) return 'Good for 1080p and most 4K at a lower bitrate';
  if (mbps >= 12) return 'Good for 1080p';
  if (mbps >= 6) return 'Good for 720p; higher quality will be converted down';
  if (mbps >= 2.5) return 'Fine for standard definition';
  return 'Too slow for smooth video';
}

export function SpeedTestButton({ serverId }: { serverId: number }) {
  const test = useSpeedTest();
  const r: SpeedTestResult | undefined = test.data;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <Button size="sm" icon={<Gauge className="size-4" />} loading={test.isPending} onClick={() => test.mutate(serverId)}>
        {r ? 'Test again' : 'Test speed'}
      </Button>
      {test.isPending ? <span className="text-fg-2">Testing for a few seconds…</span> : null}
      {r && !test.isPending ? (
        <span data-testid="speed-result">
          <strong>{r.mbps} Mbps</strong> · {r.latencyMs} ms · {speedVerdict(r.mbps)}
        </span>
      ) : null}
      {test.isError ? <span className="text-danger">{errorMessage(test.error)}</span> : null}
    </div>
  );
}
