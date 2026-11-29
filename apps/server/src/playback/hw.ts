import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { NO_HW, type BenchmarkResult, type HwCapabilities, type HwInfo } from '@opex/shared';
import type { Ctx } from '../context';
import { cacheRoot } from '../services/storage';

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export function run(bin: string, args: string[], timeoutMs = 30_000): Promise<RunResult> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let p;
    try {
      p = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: String(err) });
      return;
    }
    const timer = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    p.stderr.on('data', (d: Buffer) => {
      stderr += d.toString();
      if (stderr.length > 200_000) stderr = stderr.slice(-100_000);
    });
    p.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: stderr + String(err) });
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

/**
 * Hardware acceleration discovery: encodes/decodes tiny clips through each
 * NVIDIA path at boot and caches what works (ADR 0003).
 */
export class HwService {
  private state: HwInfo;
  private probing: Promise<HwInfo> | null = null;

  constructor(private readonly ctx: Ctx) {
    this.state = {
      ffmpegPath: ctx.config.ffmpegPath,
      ffmpegVersion: null,
      gpu: null,
      nvenc: { h264: false, hevc: false },
      nvdec: { h264: false, hevc: false, av1: false, vp9: false },
      toneMapCuda: false,
      lastProbeAt: null,
      error: null,
    };
  }

  caps(): HwCapabilities {
    if (this.ctx.config.disableHw) return NO_HW;
    const s = this.state;
    return {
      encoders: { ...s.nvenc },
      decoders: { ...s.nvdec },
      toneMap: s.toneMapCuda,
    };
  }

  info(): HwInfo {
    return { ...this.state };
  }

  /**
   * Wait for an in-flight probe (the one started at boot), at most `timeoutMs`. Without this,
   * a session created in the first seconds after start-up is planned as if there were no GPU
   * and stays on the CPU for its whole life.
   */
  async ready(timeoutMs = 15_000): Promise<void> {
    if (this.ctx.config.disableHw || !this.probing) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      this.probing.catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
    clearTimeout(timer);
  }

  probe(): Promise<HwInfo> {
    this.probing ??= this.doProbe().finally(() => {
      this.probing = null;
    });
    return this.probing;
  }

  private async doProbe(): Promise<HwInfo> {
    const ff = this.ctx.config.ffmpegPath;
    const log = this.ctx.log.child({ mod: 'hw' });
    const ver = await run(ff, ['-hide_banner', '-version'], 10_000);
    const next: HwInfo = {
      ...this.state,
      ffmpegVersion: ver.code === 0 ? (ver.stdout.split('\n')[0]?.trim() ?? null) : null,
      nvenc: { h264: false, hevc: false },
      nvdec: { h264: false, hevc: false, av1: false, vp9: false },
      toneMapCuda: false,
      error: ver.code === 0 ? null : `ffmpeg not runnable: ${ver.stderr.slice(-300)}`,
      lastProbeAt: new Date().toISOString(),
    };
    if (ver.code !== 0 || this.ctx.config.disableHw) {
      if (this.ctx.config.disableHw) next.error = 'Hardware acceleration disabled (DISABLE_HW)';
      this.state = next;
      return next;
    }
    const smi = await run('nvidia-smi', ['--query-gpu=name,driver_version', '--format=csv,noheader'], 5000);
    if (smi.code === 0) next.gpu = smi.stdout.trim().split('\n')[0] ?? null;

    const dir = path.join(cacheRoot(this.ctx), 'hwprobe');
    fs.mkdirSync(dir, { recursive: true });
    const src = ['-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=24:d=1'];
    const enc = async (codec: string, extra: string[], out: string) =>
      (await run(ff, ['-hide_banner', '-loglevel', 'error', '-y', ...src, '-c:v', codec, ...extra, out], 30_000));

    const h264 = await enc('h264_nvenc', [], path.join(dir, 'nv.h264.mp4'));
    next.nvenc.h264 = h264.code === 0;
    const hevc = await enc('hevc_nvenc', ['-profile:v', 'main10', '-pix_fmt', 'p010le'], path.join(dir, 'nv.hevc10.mp4'));
    next.nvenc.hevc = hevc.code === 0;
    if (!next.nvenc.h264) next.error = `NVENC unavailable: ${h264.stderr.trim().split('\n').slice(-2).join(' ')}`;

    const decode = async (file: string, vf?: string) => {
      if (!fs.existsSync(file)) return false;
      const args = ['-hide_banner', '-loglevel', 'error', '-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda', '-i', file];
      if (vf) args.push('-vf', vf);
      args.push('-f', 'null', '-');
      const r = await run(ff, args, 30_000);
      return r.code === 0 && !/error|failed/i.test(r.stderr);
    };
    if (next.nvenc.h264) next.nvdec.h264 = await decode(path.join(dir, 'nv.h264.mp4'));
    if (next.nvenc.hevc) {
      next.nvdec.hevc = await decode(path.join(dir, 'nv.hevc10.mp4'));
      next.toneMapCuda = await decode(
        path.join(dir, 'nv.hevc10.mp4'),
        'setparams=color_primaries=bt2020:color_trc=smpte2084:colorspace=bt2020nc,tonemap_cuda=format=nv12:p=bt709:t=bt709:m=bt709:tonemap=bt2390:peak=100:desat=0',
      );
    }
    const av1 = await enc('av1_nvenc', [], path.join(dir, 'nv.av1.mp4'));
    if (av1.code !== 0) await enc('libsvtav1', ['-preset', '12'], path.join(dir, 'nv.av1.mp4'));
    next.nvdec.av1 = next.nvdec.h264 && (await decode(path.join(dir, 'nv.av1.mp4')));
    const vp9 = await enc('libvpx-vp9', ['-deadline', 'realtime', '-cpu-used', '8'], path.join(dir, 'nv.vp9.webm'));
    next.nvdec.vp9 = next.nvdec.h264 && vp9.code === 0 && (await decode(path.join(dir, 'nv.vp9.webm')));

    log.info({ gpu: next.gpu, nvenc: next.nvenc, nvdec: next.nvdec, toneMapCuda: next.toneMapCuda }, 'hardware probe complete');
    this.state = next;
    return next;
  }

  async benchmark(): Promise<BenchmarkResult[]> {
    const ff = this.ctx.config.ffmpegPath;
    const caps = this.caps();
    const encoders = [
      ...(caps.encoders.h264 ? ['h264_nvenc'] : []),
      ...(caps.encoders.hevc ? ['hevc_nvenc'] : []),
      'libx264',
    ];
    const results: BenchmarkResult[] = [];
    for (const e of encoders) {
      const args = [
        '-hide_banner',
        '-loglevel',
        'error',
        '-progress',
        'pipe:1',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=s=1920x1080:r=24:d=10',
        '-c:v',
        e,
        ...(e === 'libx264' ? ['-preset', 'veryfast'] : ['-preset', 'p4']),
        '-b:v',
        '8M',
        '-f',
        'null',
        '-',
      ];
      const r = await run(ff, args, 120_000);
      const fps = [...r.stdout.matchAll(/^fps=([\d.]+)/gm)].pop()?.[1];
      const speed = [...r.stdout.matchAll(/^speed=\s*([\d.]+)x/gm)].pop()?.[1];
      results.push({
        encoder: e,
        ok: r.code === 0,
        fps: fps ? Number(fps) : null,
        speed: speed ? Number(speed) : null,
        error: r.code === 0 ? null : r.stderr.trim().split('\n').slice(-2).join(' '),
      });
    }
    return results;
  }
}
