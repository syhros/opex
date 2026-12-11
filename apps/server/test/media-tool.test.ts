import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { probeFile } from '../src/library/probe';
import { guardedInput, MediaToolError, protocolsFor, runMediaTool, startMediaTool } from '../src/playback/mediaTool';

// Node stands in for ffmpeg: the runner doesn't care what the tool is.
const node = process.execPath;
const script = (code: string) => ['-e', code];

describe('running ffmpeg and ffprobe', () => {
  it('refuses an input that isn’t guarded, before starting anything', async () => {
    await expect(runMediaTool(node, ['-i', '/m/a.mkv'])).rejects.toMatchObject({ name: 'MediaToolError', reason: 'unguarded' });
    expect(() => startMediaTool(node, ['-y', '-i', '/m/a.mkv', 'out.mp4'])).toThrow(/isn't guarded/);
    expect(() => startMediaTool(node, [...guardedInput('/m/a.mkv'), '--version']).kill()).not.toThrow();
  });

  it('returns stdout, or streams it when asked', async () => {
    const out = await runMediaTool(node, script('process.stdout.write("abc")'));
    expect(out.toString()).toBe('abc');
    const chunks: string[] = [];
    const rest = await runMediaTool(node, script('process.stdout.write("xyz")'), { onStdout: (b) => chunks.push(b.toString()) });
    expect(chunks.join('')).toBe('xyz');
    expect(rest.length).toBe(0);
  });

  it('fails with the tool’s last stderr line and keeps the rest', async () => {
    const err = await runMediaTool(node, script('console.error("first\\nmoov atom not found"); process.exit(1)')).then(
      () => null,
      (e: MediaToolError) => e,
    );
    if (!err) throw new Error('expected a failure');
    expect(err).toBeInstanceOf(MediaToolError);
    expect(err.message).toBe('moov atom not found');
    expect(err.reason).toBe('exit');
    expect(err.code).toBe(1);
    expect(err.stderr).toContain('first');
  });

  it('kills a tool that runs too long, or is cancelled', async () => {
    const forever = script('setInterval(() => {}, 1000)');
    await expect(runMediaTool(node, forever, { timeoutMs: 300 })).rejects.toMatchObject({ reason: 'timeout' });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 100);
    await expect(runMediaTool(node, forever, { signal: ac.signal })).rejects.toMatchObject({ reason: 'aborted' });
    await expect(runMediaTool(node, forever, { signal: AbortSignal.abort() })).rejects.toMatchObject({ reason: 'aborted' });
  });

  it('stops collecting output past the limit', async () => {
    const big = script('process.stdout.write("x".repeat(100000))');
    await expect(runMediaTool(node, big, { maxStdoutBytes: 1000 })).rejects.toMatchObject({ reason: 'too-large' });
  });

  it('reports a tool that can’t start', async () => {
    await expect(runMediaTool('/no/such/ffmpeg', [])).rejects.toMatchObject({ reason: 'start' });
  });
});

const cfg = loadConfig();
const hasFfmpeg = spawnSync(cfg.ffmpegPath, ['-version']).status === 0;

describe('what ffmpeg may open for an input', () => {
  it('lets a local file open only files, and the partial-download stream only http', () => {
    expect(protocolsFor('/media/Films/a.mkv')).toBe('file');
    expect(protocolsFor('D:/Films/a.mkv')).toBe('file');
    expect(protocolsFor('http://127.0.0.1:6739/api/internal/partial/abc')).toBe('http,tcp');
    expect(guardedInput('/m/a.mkv')).toEqual(['-protocol_whitelist', 'file', '-i', '/m/a.mkv']);
  });

  describe.skipIf(!hasFfmpeg)('with real ffprobe', () => {
    let server: http.Server;
    let base = '';
    let tmp = '';
    const hits: string[] = [];
    let media: Buffer;

    beforeAll(async () => {
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'opex-guard-'));
      const mkv = path.join(tmp, 'clip.mkv');
      const r = spawnSync(cfg.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=24:d=1', '-c:v', 'libx264', '-y', mkv]);
      expect(r.status).toBe(0);
      media = fs.readFileSync(mkv);
      server = http.createServer((req, res) => {
        hits.push(req.url ?? '');
        if (req.url === '/partial') {
          res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': media.length });
          return res.end(media);
        }
        res.writeHead(200, { 'content-type': 'video/mp2t' }).end('');
      });
      await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(() => {
      server.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    it('a playlist in the library can’t make the server fetch a URL', async () => {
      const list = path.join(tmp, 'film.m3u8');
      fs.writeFileSync(list, `#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\n${base}/from-playlist.ts\n#EXT-X-ENDLIST\n`);
      await probeFile(cfg.ffprobePath, list, { timeoutMs: 30_000 }).catch(() => undefined);
      expect(hits.filter((h) => h.startsWith('/from-playlist'))).toEqual([]);
    });

    it('still reads a download that is streamed over loopback http while it finishes', async () => {
      const r = await probeFile(cfg.ffprobePath, `${base}/partial`, { timeoutMs: 30_000 });
      expect(r.streams.some((s) => s.type === 'video')).toBe(true);
    });
  });
});
