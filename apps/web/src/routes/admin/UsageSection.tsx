/**
 * Settings → Server → Usage: CPU, memory, network and GPU for this machine and for opex, from
 * 15 minutes (a point every 10 seconds, refreshed live) to 7 days (every 2 hours).
 */
import { useQuery } from '@tanstack/react-query';
import { useRef, useState, type ReactNode } from 'react';
import { USAGE_RANGES, type UsageRange, type UsageResponse, type UsageSeries } from '@opex/shared';
import { api } from '@/lib/api';
import { formatBitrate, formatBytes } from '@/lib/format';
import { Segmented } from '@/components/ui/Controls';
import { SettingsSection } from '@/components/ui/Settings';
import { ErrorState, Skeleton } from '@/components/ui/States';

const SYSTEM = 'var(--chart-1)';
const OPEX = 'var(--chart-2)';

function useUsage(range: UsageRange) {
  return useQuery({
    queryKey: ['admin', 'usage', range],
    queryFn: () => api.get<UsageResponse>(`/api/admin/usage?range=${range}`),
    refetchInterval: (q) => Math.min(300, Math.max(10, q.state.data?.intervalS ?? 10)) * 1000,
    placeholderData: (prev) => prev,
  });
}

const percent = (v: number | null) => (v === null ? '—' : `${v > 0 && v < 10 ? v.toFixed(1) : Math.round(v)}%`);
const rate = (v: number | null) => (v === null ? '—' : v < 125 ? '0 kbps' : formatBitrate(v * 8));

/** 1, 2 or 5 × a power of ten, at least `v`. */
function niceCeil(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return ([1, 2, 5, 10].find((m) => m * p >= v) ?? 10) * p;
}

const add = (a: (number | null)[], b: (number | null)[]) => a.map((v, i) => (v === null && b[i] === null ? null : (v ?? 0) + (b[i] ?? 0)));

function lastValue(xs: (number | null)[]): number | null {
  for (let i = xs.length - 1; i >= 0; i--) if (xs[i] !== null) return xs[i]!;
  return null;
}

export function UsageSection() {
  const [range, setRange] = useState<UsageRange>('15m');
  const q = useUsage(range);
  const d = q.data;

  return (
    <SettingsSection
      title="Usage"
      bare
      testId="usage"
      description={
        d ? (
          <>
            {d.machine.cpuModel ? `${d.machine.cpuModel} · ` : ''}
            {d.machine.cpus} threads · {formatBytes(d.machine.memTotal)} memory{d.machine.gpu ? ` · ${d.machine.gpu}` : ''}. opex counts the server and the ffmpeg it runs to
            convert video.
          </>
        ) : (
          'This machine and opex, sampled every 10 seconds and kept for 7 days.'
        )
      }
    >
      <div className="mb-4 overflow-x-auto pb-1">
        <Segmented label="Time range" value={range} onChange={setRange} options={USAGE_RANGES.map((r) => ({ value: r.id, label: r.label }))} />
      </div>
      {q.isError && !d ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !d ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-60 rounded-xl" />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <UsageChart title="CPU" t={d.t} series={d.cpu} max={100} format={percent} />
          <UsageChart title="Memory" t={d.t} series={d.memory} max={d.machine.memTotal} format={(v) => (v === null ? '—' : formatBytes(v))} />
          <UsageChart
            title="Network"
            t={d.t}
            series={{ system: add(d.netIn.system, d.netOut.system), opex: add(d.netIn.opex, d.netOut.opex) }}
            format={rate}
            wide
            note={d.machine.systemNet ? undefined : 'Only opex’s traffic can be read on this system.'}
            detail={(i) => (
              <>
                <TipRow label="This machine" value={d.machine.systemNet ? `↓ ${rate(d.netIn.system[i] ?? null)}  ↑ ${rate(d.netOut.system[i] ?? null)}` : '—'} color={SYSTEM} />
                <TipRow label="opex" value={`↓ ${rate(d.netIn.opex[i] ?? null)}  ↑ ${rate(d.netOut.opex[i] ?? null)}`} color={OPEX} />
              </>
            )}
          />
          {d.gpu ? (
            <>
              <UsageChart title="GPU video encode" testId="usage-gpu-encode" t={d.t} series={d.gpu.encode} max={100} format={percent} />
              <UsageChart title="GPU video decode" testId="usage-gpu-decode" t={d.t} series={d.gpu.decode} max={100} format={percent} />
            </>
          ) : (
            <div className="flex min-h-40 flex-col rounded-xl border border-line-1 bg-bg-1 p-4 lg:col-span-2">
              <h3 className="text-sm font-semibold">GPU</h3>
              <p className="mt-auto mb-auto text-center text-sm text-fg-2">GPU video encode and decode can’t be read on this machine. opex can show them for NVIDIA cards.</p>
            </div>
          )}
        </div>
      )}
    </SettingsSection>
  );
}

function TipRow({ label, value, color }: { label: string; value: string; color: string }) {
  return (
    <div className="flex items-center gap-2 whitespace-pre">
      <span className="h-0.5 w-3 rounded-full" style={{ background: color }} aria-hidden />
      <span className="text-fg-2">{label}</span>
      <span className="ml-auto pl-3 font-medium text-fg-0 tabular-nums">{value}</span>
    </div>
  );
}

const W = 600;
const H = 160;

function linePath(values: (number | null)[], max: number): string {
  const n = values.length;
  let d = '';
  let drawing = false;
  values.forEach((v, i) => {
    if (v === null) {
      drawing = false;
      return;
    }
    const x = n > 1 ? (i / (n - 1)) * W : W / 2;
    const y = H - (Math.min(v, max) / max) * H;
    const next = values[i + 1];
    if (!drawing) {
      d += `M${x.toFixed(1)} ${y.toFixed(1)}`;
      // A lone point still shows (round caps on a zero-length line).
      if (next === null || next === undefined) d += 'h0.01';
    } else d += `L${x.toFixed(1)} ${y.toFixed(1)}`;
    drawing = true;
  });
  return d;
}

function timeLabel(t: number, long: boolean): string {
  const d = new Date(t * 1000);
  return long
    ? d.toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })
    : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

function UsageChart({
  title,
  t,
  series,
  max: fixedMax,
  format,
  note,
  detail,
  wide,
  testId,
}: {
  title: string;
  /** Span both columns. */
  wide?: boolean;
  testId?: string;
  t: number[];
  series: UsageSeries;
  /** The top of the scale (100%, all the memory); otherwise from the data. */
  max?: number;
  format: (v: number | null) => string;
  note?: string;
  detail?: (i: number) => ReactNode;
}) {
  const plot = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const all = [...series.system, ...series.opex].filter((v): v is number => v !== null);
  const max = fixedMax ?? niceCeil(Math.max(0, ...all) * 1.1);
  const long = t.length > 1 && t[t.length - 1]! - t[0]! > 24 * 3600;
  const n = t.length;
  const empty = all.length === 0;

  const onMove = (e: React.PointerEvent) => {
    const box = plot.current?.getBoundingClientRect();
    if (!box || n === 0) return;
    const i = Math.round(((e.clientX - box.left) / box.width) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  };

  const stats = (xs: (number | null)[]) => {
    const v = xs.filter((x): x is number => x !== null);
    return { now: lastValue(xs), avg: v.length ? v.reduce((a, b) => a + b, 0) / v.length : null, peak: v.length ? Math.max(...v) : null };
  };
  const sys = stats(series.system);
  const opx = stats(series.opex);
  const hx = hover === null ? 0 : n > 1 ? (hover / (n - 1)) * 100 : 50;

  return (
    <figure className={`rounded-xl border border-line-1 bg-bg-1 p-4${wide ? ' lg:col-span-2' : ''}`} data-testid={testId ?? `usage-${title.toLowerCase()}`}>
      <figcaption className="mb-3 flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h3 className="mr-auto text-sm font-semibold">{title}</h3>
        <Legend color={SYSTEM} label="This machine" value={format(sys.now)} />
        <Legend color={OPEX} label="opex" value={format(opx.now)} />
      </figcaption>
      <div className="flex gap-2">
        <div className="relative w-14 shrink-0 text-right text-[11px] text-fg-3 tabular-nums" aria-hidden>
          <span className="absolute top-0 right-0 -translate-y-1/2">{format(max)}</span>
          <span className="absolute top-1/2 right-0 -translate-y-1/2">{format(max / 2)}</span>
          <span className="absolute right-0 bottom-0 translate-y-1/2">{format(0).replace('—', '0')}</span>
        </div>
        <div
          ref={plot}
          className="relative h-36 min-w-0 flex-1 touch-pan-y"
          onPointerMove={onMove}
          onPointerDown={onMove}
          onPointerLeave={() => setHover(null)}
          aria-hidden
        >
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible">
            {[0, 0.5, 1].map((f) => (
              <line key={f} x1={0} x2={W} y1={H * f} y2={H * f} stroke="var(--line-1)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
            ))}
            <path d={linePath(series.system, max)} fill="none" stroke={SYSTEM} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
            <path d={linePath(series.opex, max)} fill="none" stroke={OPEX} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          </svg>
          {empty ? <p className="absolute inset-0 grid place-items-center text-sm text-fg-2">No samples in this range yet.</p> : null}
          {hover !== null && !empty ? (
            <>
              <div className="pointer-events-none absolute inset-y-0 w-px bg-line-3" style={{ left: `${hx}%` }} />
              {(
                [
                  [series.system[hover], SYSTEM],
                  [series.opex[hover], OPEX],
                ] as const
              ).map(([v, c], k) =>
                v === null || v === undefined ? null : (
                  <span
                    key={k}
                    className="pointer-events-none absolute size-2.5 -translate-x-1/2 translate-y-1/2 rounded-full border-2 border-bg-1"
                    style={{ left: `${hx}%`, bottom: `${(Math.min(v, max) / max) * 100}%`, background: c }}
                  />
                ),
              )}
              <div
                className="pointer-events-none absolute top-0 z-10 min-w-44 rounded-md border border-line-2 bg-bg-3 px-2.5 py-2 text-xs shadow-pop"
                style={hx > 55 ? { right: `calc(${100 - hx}% + 10px)` } : { left: `calc(${hx}% + 10px)` }}
              >
                <p className="mb-1 text-fg-2">{timeLabel(t[hover]!, long)}</p>
                {detail ? (
                  detail(hover)
                ) : (
                  <>
                    <TipRow label="This machine" value={format(series.system[hover] ?? null)} color={SYSTEM} />
                    <TipRow label="opex" value={format(series.opex[hover] ?? null)} color={OPEX} />
                  </>
                )}
              </div>
            </>
          ) : null}
        </div>
      </div>
      <div className="mt-1.5 ml-16 flex justify-between text-[11px] text-fg-3 tabular-nums" aria-hidden>
        {n ? (
          <>
            <span>{timeLabel(t[0]!, long)}</span>
            <span>{timeLabel(t[Math.floor((n - 1) / 2)]!, long)}</span>
            <span>Now</span>
          </>
        ) : null}
      </div>
      <div className="mt-3 flex flex-wrap justify-end gap-x-4 gap-y-1 border-t border-line-1 pt-2.5 text-xs" data-testid="usage-avg">
        <Legend color={SYSTEM} label="This machine avg." value={format(sys.avg)} quiet />
        <Legend color={OPEX} label="opex avg." value={format(opx.avg)} quiet />
      </div>
      {note ? <p className="mt-2 text-xs text-fg-3">{note}</p> : null}
      <table className="sr-only">
        <caption>{title}</caption>
        <thead>
          <tr>
            <th scope="col">Use</th>
            <th scope="col">Now</th>
            <th scope="col">Average</th>
            <th scope="col">Peak</th>
          </tr>
        </thead>
        <tbody>
          {(
            [
              ['This machine', sys],
              ['opex', opx],
            ] as const
          ).map(([label, s]) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              <td>{format(s.now)}</td>
              <td>{format(s.avg)}</td>
              <td>{format(s.peak)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

function Legend({ color, label, value, quiet }: { color: string; label: string; value: string; quiet?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs">
      <span className="h-0.5 w-3 rounded-full" style={{ background: color }} aria-hidden />
      <span className={quiet ? 'text-fg-3' : 'text-fg-2'}>{label}</span>
      <span className={`tabular-nums ${quiet ? 'font-medium text-fg-1' : 'font-semibold text-fg-0'}`}>{value}</span>
    </span>
  );
}
