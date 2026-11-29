import { Cpu, Gauge } from 'lucide-react';
import type { BenchmarkResult, HwInfo } from '@opex/shared';
import { cn } from '@/lib/cn';
import { Button } from '@/components/ui/Button';
import { ErrorState, Skeleton } from '@/components/ui/States';

function Yes({ ok, label }: { ok: boolean; label: string }) {
  return (
    <li className="flex items-center gap-2 text-sm">
      <span className={cn('size-2 rounded-pill', ok ? 'bg-success' : 'bg-fg-3')} aria-hidden />
      <span className={ok ? 'text-fg-0' : 'text-fg-2'}>{label}</span>
      <span className="sr-only">{ok ? 'available' : 'not available'}</span>
    </li>
  );
}

const ENCODER_LABELS: Record<string, string> = {
  h264_nvenc: 'GPU H.264',
  hevc_nvenc: 'GPU HEVC',
  libx264: 'CPU H.264',
};
export const encoderLabel = (e: string) => ENCODER_LABELS[e] ?? e;

/** Hardware detection summary + one-click benchmark. */
export function HwPanel({
  hw,
  loading,
  error,
  onRetry,
  benchmark,
  onBenchmark,
  benchmarking,
  benchmarkError,
}: {
  hw: HwInfo | undefined;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  benchmark: BenchmarkResult[] | undefined;
  onBenchmark: () => void;
  benchmarking: boolean;
  benchmarkError?: unknown;
}) {
  if (error) return <ErrorState error={error} onRetry={onRetry} title="Couldn’t detect hardware" compact />;
  return (
    <div className="rounded-lg border border-line-2 bg-bg-1 p-4">
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-md bg-bg-3">
          <Cpu className="size-5 text-fg-1" />
        </span>
        <div className="min-w-0 flex-1">
          {loading || !hw ? (
            <>
              <Skeleton className="h-4 w-48" />
              <Skeleton className="mt-2 h-3 w-64" />
            </>
          ) : (
            <>
              <p className="font-semibold">{hw.gpu ?? 'No NVIDIA GPU detected'}</p>
              <p className="truncate text-xs text-fg-2">
                {hw.ffmpegVersion ? `FFmpeg ${hw.ffmpegVersion}` : hw.ffmpegPath}
                {hw.error ? ` · ${hw.error}` : ''}
              </p>
              {/* NVENC encodes and NVDEC decodes: grouped and named for what they do, as the
                  two lists otherwise read like the same items twice. */}
              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <p className="mb-1.5 text-2xs font-semibold uppercase tracking-wide text-fg-2">GPU encoding (NVENC)</p>
                  <ul className="flex flex-col gap-1.5">
                    <Yes ok={hw.nvenc.h264} label="H.264" />
                    <Yes ok={hw.nvenc.hevc} label="HEVC (H.265)" />
                    <Yes ok={hw.toneMapCuda} label="HDR tone mapping" />
                  </ul>
                </div>
                <div>
                  <p className="mb-1.5 text-2xs font-semibold uppercase tracking-wide text-fg-2">GPU decoding (NVDEC)</p>
                  <ul className="flex flex-col gap-1.5">
                    <Yes ok={hw.nvdec.h264} label="H.264" />
                    <Yes ok={hw.nvdec.hevc} label="HEVC (H.265)" />
                    <Yes ok={hw.nvdec.av1} label="AV1" />
                  </ul>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-line-1 pt-4">
        <Button size="sm" onClick={onBenchmark} loading={benchmarking} icon={<Gauge className="size-4" />}>
          Run benchmark
        </Button>
        {benchmarkError ? <span className="text-sm text-danger">Benchmark failed</span> : null}
        {benchmark?.map((b) => (
          <span key={b.encoder} className={cn('rounded-pill px-2.5 py-1 text-xs font-medium', b.ok ? 'bg-success/15 text-success' : 'bg-danger/15 text-danger')}>
            {encoderLabel(b.encoder)}: {b.ok ? `${b.fps != null ? Math.round(b.fps) : '?'} fps${b.speed != null ? ` · ${b.speed.toFixed(1)}×` : ''}` : (b.error ?? 'failed')}
          </span>
        ))}
        {benchmark?.length ? (
          <p className="basis-full text-xs text-fg-2">
            Encoding a 1080p test video. 24 fps (1×) is real time, so 3× can keep about three streams going at once.
          </p>
        ) : null}
      </div>
    </div>
  );
}
