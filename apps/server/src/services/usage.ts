/**
 * Settings → Server → Usage. Every 10 seconds: CPU, memory, network and GPU for the whole machine
 * and for opex (this server plus the ffmpeg processes it runs), saved for 7 days and read back
 * averaged into 80–100 points for whichever range is shown.
 *
 * How each is read, cheaply:
 *  - CPU and memory: Node's own counters for the machine and this process. ffmpeg's from
 *    /proc on Linux (children of this process) or `tasklist` on Windows (ffmpeg.exe).
 *  - Network: the machine's from /proc/net/dev (Linux) or `netstat -e` (Windows); opex's is
 *    every byte through its web server's sockets.
 *  - GPU: `nvidia-smi` for the card overall, and `nvidia-smi pmon` per process for opex's own
 *    ffmpeg (its busiest engine: 3D/compute, encoder or decoder). Not the encoder as a whole:
 *    OBS, ShadowPlay or another media server use it too. An AMD card's busy percent on Linux
 *    (overall only). Others can't be read without admin rights, so no GPU chart.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import type { Server } from 'node:net';
import type { Socket } from 'node:net';
import os from 'node:os';
import { USAGE_KEEP_S, USAGE_RANGES, USAGE_SAMPLE_S, usageInterval, type UsageRange, type UsageResponse, type UsageSeries } from '@opex/shared';
import type { Ctx } from '../context';

export interface UsageSample {
  cpuSys: number | null;
  cpuOpex: number | null;
  memSys: number | null;
  memOpex: number | null;
  netInSys: number | null;
  netOutSys: number | null;
  netInOpex: number | null;
  netOutOpex: number | null;
  gpuSys: number | null;
  gpuOpex: number | null;
}

export interface UsageProbe {
  read(): Promise<UsageSample>;
  machine(): UsageResponse['machine'];
}

const COLUMNS: [keyof UsageSample, string][] = [
  ['cpuSys', 'cpu_sys'],
  ['cpuOpex', 'cpu_opex'],
  ['memSys', 'mem_sys'],
  ['memOpex', 'mem_opex'],
  ['netInSys', 'net_in_sys'],
  ['netOutSys', 'net_out_sys'],
  ['netInOpex', 'net_in_opex'],
  ['netOutOpex', 'net_out_opex'],
  ['gpuSys', 'gpu_sys'],
  ['gpuOpex', 'gpu_opex'],
];

function run(file: string, args: string[], timeoutMs = 5000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

const round = (n: number, places = 1) => Math.round(n * 10 ** places) / 10 ** places;
const pct = (n: number) => round(Math.min(100, Math.max(0, n)));

function cpuTimes(): { idle: number; total: number } {
  let idle = 0;
  let total = 0;
  for (const c of os.cpus()) {
    const t = c.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

interface ChildUse {
  /** CPU seconds used so far, per process. */
  cpu: Map<number, number>;
  mem: number;
}

/** Linux: this process's children (ffmpeg, ffprobe) from /proc. */
function linuxChildren(): ChildUse {
  const cpu = new Map<number, number>();
  let mem = 0;
  const page = 4096;
  for (const d of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const stat = fs.readFileSync(`/proc/${d}/stat`, 'utf8');
      const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      if (Number(f[1]) !== process.pid) continue;
      cpu.set(Number(d), (Number(f[11]) + Number(f[12])) / 100);
      mem += Number(f[21]) * page;
    } catch {
      /* it exited */
    }
  }
  return { cpu, mem };
}

/** Windows: ffmpeg.exe processes (opex's transcodes) from tasklist. CPU time is to the second. */
async function windowsChildren(): Promise<ChildUse> {
  const out = await run('tasklist', ['/FO', 'CSV', '/NH', '/V', '/FI', 'IMAGENAME eq ffmpeg.exe']);
  const cpu = new Map<number, number>();
  let mem = 0;
  for (const line of out.split(/\r?\n/)) {
    const cols = [...line.matchAll(/"([^"]*)"/g)].map((m) => m[1]!);
    if (cols.length < 8 || !/^\d+$/.test(cols[1]!)) continue;
    mem += Number(cols[4]!.replace(/\D/g, '')) * 1024;
    const [h, m, s] = cols[7]!.split(':').map(Number);
    cpu.set(Number(cols[1]), (h ?? 0) * 3600 + (m ?? 0) * 60 + (s ?? 0));
  }
  return { cpu, mem };
}

async function systemNetBytes(): Promise<{ rx: number; tx: number } | null> {
  if (process.platform === 'linux') {
    let rx = 0;
    let tx = 0;
    for (const line of fs.readFileSync('/proc/net/dev', 'utf8').split('\n').slice(2)) {
      const [name, rest] = line.split(':');
      if (!rest || name!.trim() === 'lo') continue;
      const f = rest.trim().split(/\s+/).map(Number);
      rx += f[0] ?? 0;
      tx += f[8] ?? 0;
    }
    return { rx, tx };
  }
  if (process.platform === 'win32') {
    const out = await run('netstat', ['-e']);
    const m = /^\s*Bytes\s+(\d+)\s+(\d+)/m.exec(out);
    return m ? { rx: Number(m[1]), tx: Number(m[2]) } : null;
  }
  return null;
}

/** The real machine. `opexBytes` counts what went through opex's own sockets. */
export class SystemProbe implements UsageProbe {
  private cpu = cpuTimes();
  private proc = process.cpuUsage();
  private at = process.hrtime.bigint();
  private children = new Map<number, number>();
  private net: { rx: number; tx: number } | null = null;
  private opexNet: { rx: number; tx: number };
  private gpuKind: 'nvidia' | 'amd' | null | undefined;
  private gpuName: string | null = null;

  constructor(private readonly opexBytes: () => { rx: number; tx: number }) {
    this.opexNet = opexBytes();
  }

  machine(): UsageResponse['machine'] {
    const cpus = os.cpus();
    return {
      cpus: cpus.length,
      cpuModel: cpus[0]?.model.trim() ?? '',
      memTotal: os.totalmem(),
      gpu: this.gpuName,
      systemNet: process.platform === 'linux' || process.platform === 'win32',
    };
  }

  async read(): Promise<UsageSample> {
    const now = process.hrtime.bigint();
    const elapsedS = Number(now - this.at) / 1e9 || USAGE_SAMPLE_S;
    this.at = now;
    const cores = os.cpus().length || 1;

    const cpu = cpuTimes();
    const dTotal = cpu.total - this.cpu.total;
    const cpuSys = dTotal > 0 ? pct((1 - (cpu.idle - this.cpu.idle) / dTotal) * 100) : null;
    this.cpu = cpu;

    const proc = process.cpuUsage();
    let opexCpuS = (proc.user - this.proc.user + proc.system - this.proc.system) / 1e6;
    this.proc = proc;
    let childMem = 0;
    let kidPids: number[] = [];
    try {
      const kids = process.platform === 'linux' ? linuxChildren() : process.platform === 'win32' ? await windowsChildren() : null;
      if (kids) {
        for (const [pid, s] of kids.cpu) opexCpuS += Math.max(0, s - (this.children.get(pid) ?? s));
        this.children = kids.cpu;
        childMem = kids.mem;
        kidPids = [...kids.cpu.keys()];
      }
    } catch {
      /* counted without ffmpeg this time */
    }

    let netInSys: number | null = null;
    let netOutSys: number | null = null;
    try {
      const n = await systemNetBytes();
      if (n && this.net) {
        netInSys = round(Math.max(0, n.rx - this.net.rx) / elapsedS, 0);
        netOutSys = round(Math.max(0, n.tx - this.net.tx) / elapsedS, 0);
      }
      this.net = n;
    } catch {
      /* no network figure this time */
    }
    const o = this.opexBytes();
    const netInOpex = round(Math.max(0, o.rx - this.opexNet.rx) / elapsedS, 0);
    const netOutOpex = round(Math.max(0, o.tx - this.opexNet.tx) / elapsedS, 0);
    this.opexNet = o;

    const gpu = await this.gpu(kidPids);
    return {
      cpuSys,
      cpuOpex: pct((opexCpuS / elapsedS / cores) * 100),
      memSys: os.totalmem() - os.freemem(),
      memOpex: process.memoryUsage.rss() + childMem,
      netInSys,
      netOutSys,
      netInOpex,
      netOutOpex,
      gpuSys: gpu?.sys ?? null,
      gpuOpex: gpu?.opex ?? null,
    };
  }

  private async nvidiaProcesses(pids: number[]): Promise<number | null> {
    try {
      return pmonUse(await run('nvidia-smi', ['pmon', '-c', '1', '-s', 'u']), pids);
    } catch {
      return null;
    }
  }

  private async gpu(pids: number[]): Promise<{ sys: number; opex: number | null } | null> {
    if (this.gpuKind === null) return null;
    if (this.gpuKind === undefined || this.gpuKind === 'nvidia') {
      try {
        const out = await run('nvidia-smi', ['--query-gpu=utilization.gpu,utilization.encoder,utilization.decoder,name', '--format=csv,noheader,nounits']);
        const rows = out.trim().split(/\r?\n/).map((l) => l.split(',').map((s) => s.trim()));
        if (!rows.length || rows[0]!.length < 4) throw new Error('no GPU listed');
        this.gpuKind = 'nvidia';
        this.gpuName = rows.map((r) => r.slice(3).join(',')).join(' + ');
        const max = (i: number) => Math.max(...rows.map((r) => Number(r[i]) || 0));
        return { sys: pct(max(0)), opex: pids.length ? await this.nvidiaProcesses(pids) : 0 };
      } catch {
        if (this.gpuKind === 'nvidia') return null; // a hiccup: try again next time
      }
    }
    if (process.platform === 'linux') {
      try {
        const card = fs.readdirSync('/sys/class/drm').find((c) => /^card\d+$/.test(c) && fs.existsSync(`/sys/class/drm/${c}/device/gpu_busy_percent`));
        if (card) {
          this.gpuKind = 'amd';
          this.gpuName ??= 'AMD GPU';
          return { sys: pct(Number(fs.readFileSync(`/sys/class/drm/${card}/device/gpu_busy_percent`, 'utf8'))), opex: null };
        }
      } catch {
        /* none */
      }
    }
    this.gpuKind = null;
    return null;
  }
}

/**
 * `nvidia-smi pmon` lines: "gpu pid type sm mem enc dec … command", "-" for idle. Returns the
 * busiest engine summed over these processes, in percent.
 */
export function pmonUse(out: string, pids: Iterable<number>): number {
  const want = new Set(pids);
  const sum = { sm: 0, enc: 0, dec: 0 };
  for (const line of out.split(/\r?\n/)) {
    if (line.startsWith('#')) continue;
    const f = line.trim().split(/\s+/);
    if (f.length < 7 || !want.has(Number(f[1]))) continue;
    const n = (v: string | undefined) => (v && /^\d+$/.test(v) ? Number(v) : 0);
    sum.sm += n(f[3]);
    sum.enc += n(f[5]);
    sum.dec += n(f[6]);
  }
  return pct(Math.max(sum.sm, sum.enc, sum.dec));
}

export class UsageService {
  private timer: NodeJS.Timeout | null = null;
  private lastPrune = 0;
  private live = new Set<Socket>();
  private closed = { rx: 0, tx: 0 };
  private readonly probe: UsageProbe;

  constructor(
    private readonly ctx: Pick<Ctx, 'db' | 'log'>,
    probe?: UsageProbe,
  ) {
    this.probe = probe ?? new SystemProbe(() => this.socketBytes());
  }

  /** Count the bytes through a server's connections as opex's network use. */
  watch(server: Server): void {
    server.on('connection', (s: Socket) => {
      this.live.add(s);
      s.once('close', () => {
        this.closed.rx += s.bytesRead;
        this.closed.tx += s.bytesWritten;
        this.live.delete(s);
      });
    });
  }

  private socketBytes(): { rx: number; tx: number } {
    let rx = this.closed.rx;
    let tx = this.closed.tx;
    for (const s of this.live) {
      rx += s.bytesRead;
      tx += s.bytesWritten;
    }
    return { rx, tx };
  }

  start(): void {
    if (this.timer) return;
    const tick = () => void this.sample().catch((err: unknown) => this.ctx.log.debug({ err }, 'usage sample failed'));
    this.timer = setInterval(tick, USAGE_SAMPLE_S * 1000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async sample(now = Date.now()): Promise<void> {
    this.record(await this.probe.read(), Math.floor(now / 1000));
    if (now - this.lastPrune > 60 * 60_000) {
      this.lastPrune = now;
      this.prune(now);
    }
  }

  record(s: UsageSample, atS: number): void {
    const t = Math.floor(atS / USAGE_SAMPLE_S) * USAGE_SAMPLE_S;
    this.ctx.db.$client
      .prepare(`INSERT OR REPLACE INTO usage_samples (t, ${COLUMNS.map((c) => c[1]).join(', ')}) VALUES (?${', ?'.repeat(COLUMNS.length)})`)
      .run(t, ...COLUMNS.map(([k]) => s[k]));
  }

  /** Drop samples older than 7 days; returns how many. */
  prune(now = Date.now()): number {
    return this.ctx.db.$client.prepare('DELETE FROM usage_samples WHERE t < ?').run(Math.floor(now / 1000) - USAGE_KEEP_S).changes;
  }

  query(range: UsageRange, now = Date.now()): UsageResponse {
    const rangeS = USAGE_RANGES.find((r) => r.id === range)!.seconds;
    const step = usageInterval(rangeS);
    const n = Math.ceil(rangeS / step);
    const last = Math.floor(now / 1000 / step) * step;
    const first = last - (n - 1) * step;
    const t = Array.from({ length: n }, (_, i) => first + i * step);
    const rows = this.ctx.db.$client
      .prepare(`SELECT t - (t % ?) AS b, ${COLUMNS.map(([k, c]) => `AVG(${c}) AS ${k}`).join(', ')} FROM usage_samples WHERE t >= ? GROUP BY b`)
      .all(step, first) as ({ b: number } & UsageSample)[];
    const byBucket = new Map(rows.map((r) => [r.b, r]));
    const col = (k: keyof UsageSample, places = 1) =>
      t.map((b) => {
        const v = byBucket.get(b)?.[k];
        return v === null || v === undefined ? null : round(v, places);
      });
    const series = (sys: keyof UsageSample, opex: keyof UsageSample, places = 1): UsageSeries => ({ system: col(sys, places), opex: col(opex, places) });
    const machine = this.probe.machine();
    const gpu = series('gpuSys', 'gpuOpex');
    const hasGpu = machine.gpu !== null || gpu.system.some((v) => v !== null);
    return {
      range,
      intervalS: step,
      t,
      cpu: series('cpuSys', 'cpuOpex'),
      memory: series('memSys', 'memOpex', 0),
      netIn: series('netInSys', 'netInOpex', 0),
      netOut: series('netOutSys', 'netOutOpex', 0),
      gpu: hasGpu ? gpu : null,
      machine,
    };
  }
}
