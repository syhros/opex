import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { DownloadInfo, DownloadSettingsResponse, ReleaseSearchResponse } from '@opex/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { hashPassword } from '../src/auth/auth';
import { downloads, jobs, libraries, mediaFiles, items, users } from '../src/db/schema';
import { planTorrent, safeName } from '../src/downloads/plan';
import { parseQuality, parseScope, releaseTitle, sameTitle } from '../src/downloads/release';
import { ProwlarrClient } from '../src/downloads/clients';
import { isPublicAddress } from '../src/downloads/linkFetch';
import { mapQbitState, watchVerdict } from '../src/downloads/service';
import { scanLibrary } from '../src/library/scanner';
import { magnetInfoHash, torrentInfoHash } from '../src/downloads/torrent';
import { startFakeTmdb, type FakeTmdb } from './fake-tmdb';
import { createTestEnv, type TestEnv } from './helpers';


describe('fetching a torrent from Prowlarr', () => {
  it('sends the API key to Prowlarr only, never to the indexer a redirect points at', async () => {
    const seen: { host: string; key: string | undefined }[] = [];
    const torrent = Buffer.from('d4:infod4:name1:xee');
    const indexer = http.createServer((req, res) => {
      seen.push({ host: 'indexer', key: req.headers['x-api-key'] as string | undefined });
      res.writeHead(200, { 'content-type': 'application/x-bittorrent' }).end(torrent);
    });
    const indexerUrl = await listen(indexer);
    const prowlarr = http.createServer((req, res) => {
      seen.push({ host: 'prowlarr', key: req.headers['x-api-key'] as string | undefined });
      res.writeHead(302, { location: `${indexerUrl}/dl/abc.torrent` }).end();
    });
    const prowlarrUrl = await listen(prowlarr);
    try {
      // The fake indexer is on this machine too; real indexers must be on public addresses.
      const client = new ProwlarrClient(prowlarrUrl, 'secret-key', () => true);
      const got = await client.fetchTorrent(`${prowlarrUrl}/api/v1/indexer/1/download?link=x`);
      expect(got).toEqual({ torrent });
      expect(seen).toEqual([
        { host: 'prowlarr', key: 'secret-key' },
        { host: 'indexer', key: undefined },
      ]);
      // A result whose download link already points at the indexer gets no key either.
      seen.length = 0;
      await client.fetchTorrent(`${indexerUrl}/dl/direct.torrent`);
      expect(seen).toEqual([{ host: 'indexer', key: undefined }]);
    } finally {
      indexer.close();
      prowlarr.close();
    }
  });

  it('won’t follow a release link to this machine, the LAN, a tailnet or cloud metadata', async () => {
    let hits = 0;
    const internal = http.createServer((_req, res) => {
      hits++;
      res.end('secret');
    });
    const internalUrl = await listen(internal);
    const prowlarr = http.createServer((req, res) => {
      res.writeHead(302, { location: `${internalUrl}/admin/reboot` }).end();
    });
    const prowlarrUrl = await listen(prowlarr);
    try {
      const client = new ProwlarrClient(prowlarrUrl, 'k');
      // Prowlarr itself (its own origin) may be local; where it redirects to may not.
      await expect(client.fetchTorrent(`${prowlarrUrl}/download`)).rejects.toThrow(/private address/);
      await expect(client.fetchTorrent(`${internalUrl}/x.torrent`)).rejects.toThrow(/private address/);
      await expect(client.fetchTorrent('http://169.254.169.254/latest/meta-data/')).rejects.toThrow(/private address/);
      await expect(client.fetchTorrent('http://[::1]:9/x')).rejects.toThrow(/private address/);
      await expect(client.fetchTorrent('http://localhost:9/x')).rejects.toThrow(/private address/);
      await expect(client.fetchTorrent('file:///etc/passwd')).rejects.toThrow(/web address/);
      expect(hits).toBe(0);
      expect(await client.fetchTorrent('magnet:?xt=urn:btih:abc')).toEqual({ magnet: 'magnet:?xt=urn:btih:abc' });
    } finally {
      internal.close();
      prowlarr.close();
    }
  });

  it('stops reading a torrent past 20 MB instead of holding all of it in memory', async () => {
    let sent = 0;
    const endless = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/x-bittorrent' });
      const chunk = Buffer.alloc(1024 * 1024);
      const pump = () => {
        while (sent < 200 * 1024 * 1024 && res.write(chunk)) sent += chunk.length;
        if (sent < 200 * 1024 * 1024) res.once('drain', pump);
        else res.end();
      };
      res.on('close', () => res.removeAllListeners('drain'));
      pump();
    });
    const url = await listen(endless);
    const big = http.createServer((_req, res) => res.writeHead(200, { 'content-length': String(50 * 1024 * 1024) }).end());
    const bigUrl = await listen(big);
    try {
      const client = new ProwlarrClient(url, 'k');
      await expect(client.fetchTorrent(`${url}/huge.torrent`)).rejects.toThrow(/too big/);
      expect(sent).toBeLessThan(100 * 1024 * 1024);
      await expect(new ProwlarrClient(bigUrl, 'k').fetchTorrent(`${bigUrl}/x.torrent`)).rejects.toThrow(/too big/);
    } finally {
      endless.close();
      big.close();
    }
  });
});

describe('which addresses count as public', () => {
  it('refuses this machine, private networks, Tailscale, link-local and metadata', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '100.101.102.103', '169.254.169.254', '0.0.0.0', '::1', '::', 'fd7a:115c:a1e0::1', 'fe80::1', '::ffff:127.0.0.1', '64:ff9b::10.0.0.1', '224.0.0.1']) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
    for (const ip of ['1.1.1.1', '93.184.216.34', '2606:4700:4700::1111', '::ffff:8.8.8.8', '64:ff9b::8.8.8.8']) {
      expect(isPublicAddress(ip), ip).toBe(true);
    }
  });
});

// ── Unit ─────────────────────────────────────────────────────────────────

describe('release names', () => {
  it('reads quality', () => {
    expect(parseQuality('Orbit.2022.2160p.WEB-DL.DDP5.1.Atmos.DV.HDR.HEVC-GRP')).toEqual({
      resolution: '2160p',
      source: 'web-dl',
      codec: 'hevc',
      hdr: 'dv',
      hdrFormats: ['dv', 'hdr10'],
      audio: 'Atmos 5.1',
    });
    expect(parseQuality('Orbit 2022 1080p BluRay REMUX AVC TrueHD 7.1 Atmos')).toMatchObject({
      resolution: '1080p',
      source: 'remux',
      codec: 'avc',
      audio: 'TrueHD Atmos',
    });
    expect(parseQuality('Orbit.2022.720p.WEBRip.x264.AAC')).toMatchObject({
      resolution: '720p',
      source: 'webrip',
      codec: 'avc',
      audio: 'AAC',
    });
    expect(parseQuality('Orbit.2022.HDCAM.x264')).toMatchObject({ source: 'cam' });
    expect(parseQuality('Signal.Lost.S02E03.HDTV.x265')).toMatchObject({
      source: 'hdtv',
      codec: 'hevc',
      resolution: null,
    });
  });

  it('reads every HDR format a release carries', () => {
    const hdr = (n: string) => parseQuality(n).hdrFormats;
    expect(hdr('Orbit.2022.2160p.WEB-DL.DV.HEVC-GRP')).toEqual(['dv']);
    expect(hdr('Orbit.2022.2160p.BluRay.HDR10+.HEVC-GRP')).toEqual(['hdr10+']);
    expect(hdr('Orbit.2022.2160p.WEB-DL.DV.HDR10Plus.HEVC')).toEqual(['dv', 'hdr10+']);
    expect(hdr('Orbit.2022.2160p.UHD.BluRay.HDR10.x265')).toEqual(['hdr10']);
    expect(hdr('Orbit 2022 2160p HLG HEVC')).toEqual(['hlg']);
    expect(hdr('Orbit.2022.1080p.WEB-DL.x264')).toEqual([]);
    expect(parseQuality('Orbit.2022.2160p.HDR10+.HDR.x265')).toMatchObject({
      hdr: 'hdr10+',
      hdrFormats: ['hdr10+', 'hdr10'],
    });
    expect(parseQuality('Orbit.2022.2160p.HLG.x265').hdr).toBe('hdr');
  });

  it('reads the season / episode scope', () => {
    expect(parseScope('Signal.Lost.S02E03.1080p.WEB')).toEqual({
      seasons: [2],
      episode: 3,
      complete: false,
    });
    expect(parseScope('Signal Lost S02 1080p')).toEqual({
      seasons: [2],
      episode: null,
      complete: false,
    });
    expect(parseScope('Signal.Lost.S01-S03.Complete.1080p')).toEqual({
      seasons: [1, 2, 3],
      episode: null,
      complete: true,
    });
    expect(parseScope('Signal Lost Season 2 720p')).toEqual({
      seasons: [2],
      episode: null,
      complete: false,
    });
    expect(parseScope('Signal.Lost.Complete.Series.720p')).toMatchObject({
      seasons: [],
      complete: true,
    });
    expect(parseScope('Orbit.2022.1080p')).toEqual({ seasons: [], episode: null, complete: false });
  });

  it('compares titles loosely', () => {
    expect(releaseTitle('Signal.Lost.S02E03.1080p.WEB')).toEqual({
      title: 'Signal Lost',
      year: null,
    });
    expect(releaseTitle('Orbit.2022.2160p.WEB-DL')).toEqual({ title: 'Orbit', year: 2022 });
    expect(sameTitle('Ember and Ash', ['Ember & Ash'])).toBe(true);
    expect(sameTitle('The Office US', ['The Office'])).toBe(true);
    expect(sameTitle('Orbital Decay', ['Orbit'])).toBe(false);
  });

  it('maps qBittorrent states', () => {
    expect(mapQbitState('metaDL')).toBe('metadata');
    expect(mapQbitState('downloading')).toBe('downloading');
    expect(mapQbitState('stalledDL')).toBe('stalled');
    expect(mapQbitState('stoppedDL')).toBe('paused');
    expect(mapQbitState('stalledUP')).toBe('completed');
    expect(mapQbitState('missingFiles')).toBe('error');
  });
});

describe('torrent hashes', () => {
  it('hashes the info dictionary of a .torrent and reads magnets', () => {
    const info = 'd6:lengthi3e4:name5:a.mkv12:piece lengthi16384e6:pieces20:aaaaaaaaaaaaaaaaaaaae';
    const buf = Buffer.from(`d8:announce14:http://t.local4:info${info}e`, 'latin1');
    expect(torrentInfoHash(buf)).toBe(
      crypto.createHash('sha1').update(Buffer.from(info, 'latin1')).digest('hex'),
    );
    expect(torrentInfoHash(Buffer.from('<html>not a torrent</html>'))).toBeNull();
    expect(
      magnetInfoHash('magnet:?xt=urn:btih:ABCDEF0123456789ABCDEF0123456789ABCDEF01&dn=x'),
    ).toBe('abcdef0123456789abcdef0123456789abcdef01');
    // Base32 form of the same 20 bytes.
    const b32 = 'VPG66AJDIVTYTK6N54ASGRLHRGV433YB';
    expect(magnetInfoHash(`magnet:?xt=urn:btih:${b32}`)).toBe(
      'abcdef0123456789abcdef0123456789abcdef01',
    );
  });
});

describe('planning library names', () => {
  it('names a film and its subtitles, skipping samples and junk', () => {
    const plan = planTorrent(
      {
        kind: 'movie',
        title: 'Orbit: Part One',
        year: 2022,
        tmdbId: 900003,
        season: null,
        episode: null,
        releaseTitle: 'Orbit.2022.2160p',
      },
      [
        { index: 0, name: 'Orbit.2022.2160p/Orbit.2022.2160p.mkv', size: 4e9 },
        { index: 1, name: 'Orbit.2022.2160p/Sample/orbit-sample.mkv', size: 60e6 },
        { index: 2, name: 'Orbit.2022.2160p/Subs/2_English.srt', size: 80e3 },
        { index: 3, name: 'Orbit.2022.2160p/Subs/3_French.forced.srt', size: 20e3 },
        { index: 4, name: 'Orbit.2022.2160p/RARBG.txt', size: 100 },
        { index: 5, name: 'Orbit.2022.2160p/setup.exe', size: 2e6 },
        { index: 6, name: 'Orbit.2022.2160p/Orbit.2022.en.hi.srt', size: 80e3 },
        { index: 7, name: 'Orbit.2022.2160p/Subs/14_Hindi.srt', size: 80e3 },
      ],
    );
    expect(plan.folderName).toBe('Orbit - Part One (2022) {tmdb-900003}');
    expect(plan.keep.map((k) => [k.index, k.renamed])).toEqual([
      [0, 'Orbit - Part One (2022).mkv'],
      [2, 'Orbit - Part One (2022).eng.srt'],
      [3, 'Orbit - Part One (2022).fre.forced.srt'],
      // "hi" after a language is hearing impaired; Hindi is spelt out.
      [6, 'Orbit - Part One (2022).eng.sdh.srt'],
      [7, 'Orbit - Part One (2022).hin.srt'],
    ]);
    expect(plan.skip.sort()).toEqual([1, 4, 5]);
    expect(safeName('What?: A/B "Story". ')).toBe('What - A B Story');
  });

  it('puts a season pack into Season folders with episode numbers', () => {
    const plan = planTorrent(
      {
        kind: 'show',
        title: 'Signal Lost',
        year: 2019,
        tmdbId: 910001,
        season: 2,
        episode: null,
        releaseTitle: 'Signal.Lost.S02.1080p.WEB',
      },
      [
        {
          index: 0,
          name: 'Signal.Lost.S02.1080p.WEB/Signal.Lost.S02E02.1080p.WEB.mkv',
          size: 900e6,
        },
        {
          index: 1,
          name: 'Signal.Lost.S02.1080p.WEB/Signal.Lost.S02E01.1080p.WEB.mkv',
          size: 900e6,
        },
        {
          index: 2,
          name: 'Signal.Lost.S02.1080p.WEB/Subs/Signal.Lost.S02E01.1080p.WEB/2_English.srt',
          size: 50e3,
        },
      ],
    );
    expect(plan.folderName).toBe('Signal Lost (2019) {tmdb-910001}');
    expect(plan.keep.map((k) => [k.index, k.renamed])).toEqual([
      [1, 'Season 02/Signal Lost - S02E01.mkv'],
      [0, 'Season 02/Signal Lost - S02E02.mkv'],
      [2, 'Season 02/Signal Lost - S02E01.eng.srt'],
    ]);
  });
});

describe('watch-now rule', () => {
  const base = { inLibrary: true, held: false, runtimeS: 6000 };
  it('opens once the rest arrives 5 minutes before playback needs it', () => {
    expect(watchVerdict({ ...base, progress: 0.4, etaS: 5700 })).toEqual({
      canWatch: true,
      note: null,
    });
    expect(watchVerdict({ ...base, progress: 0.4, etaS: 5701 })).toEqual({
      canWatch: false,
      note: 'Ready to watch in about 1 min',
    });
    expect(watchVerdict({ ...base, progress: 0.1, etaS: 9000 }).note).toBe(
      'Ready to watch in about 55 min',
    );
    expect(watchVerdict({ ...base, progress: 0.4, etaS: null }).canWatch).toBe(false);
    expect(watchVerdict({ ...base, progress: 0.4, etaS: 10, held: true }).canWatch).toBe(false);
    expect(watchVerdict({ ...base, progress: 0.4, etaS: 10, inLibrary: false }).canWatch).toBe(
      false,
    );
    expect(watchVerdict({ ...base, progress: 1, etaS: 0 }).canWatch).toBe(true);
  });

  it('says what it is waiting for, and gives long waits in hours', () => {
    const base = { inLibrary: false, held: false, runtimeS: 6000 };
    expect(watchVerdict({ ...base, progress: 0.01, etaS: null, held: true }).note).toBe(
      'Waiting for the start of the file',
    );
    expect(watchVerdict({ ...base, progress: 0.05, etaS: 100, endPending: true })).toEqual({
      canWatch: false,
      note: 'Waiting for the end of the file',
    });
    // A slow torrent: the wait matters more than which piece is missing.
    expect(watchVerdict({ ...base, progress: 0.05, etaS: 50_000, held: true }).note).toBe(
      'Ready to watch in about 12 h',
    );
    expect(
      watchVerdict({ ...base, inLibrary: true, progress: 0.05, etaS: 6000 - 300 + 7800 }).note,
    ).toBe('Ready to watch in about 2 h 10 min');
    expect(watchVerdict({ ...base, progress: 0.05, etaS: 400_000, endPending: true }).note).toBe(
      'Ready to watch in about 5 days',
    );
  });
});

// ── Fakes ────────────────────────────────────────────────────────────────

const MB = 1024 * 1024;

interface FakeTorrent {
  hash: string;
  name: string;
  state: string;
  dlspeed: number;
  save_path: string;
  category: string;
  form: Record<string, string>;
  files: { name: string; size: number; progress: number; priority: number }[];
  pieceSize: number;
  pieces: number[];
}

function listen(server: http.Server): Promise<string> {
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`),
    ),
  );
}

async function body(req: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

function startFakeQbit(
  opts: {
    /** Default save path for new torrents (and /app/preferences). */
    savePath?: string;
    /** Like a real qBittorrent given a path it can't use: setLocation answers 200 and does nothing. */
    accepts?: (location: string) => boolean;
  } = {},
) {
  const torrents = new Map<string, FakeTorrent>();
  const calls: { path: string; fields: Record<string, string> }[] = [];
  const categories: Record<string, unknown> = {};
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://x');
    const p = url.pathname.replace('/api/v2', '');
    const send = (code: number, data: unknown) => {
      res.writeHead(code, {
        'content-type': typeof data === 'string' ? 'text/plain' : 'application/json',
      });
      res.end(typeof data === 'string' ? data : JSON.stringify(data));
    };
    let fields: Record<string, string> = {};
    let upload: Buffer | null = null;
    if (req.method === 'POST') {
      const raw = await body(req);
      const ct = String(req.headers['content-type'] ?? '');
      if (ct.startsWith('multipart/')) {
        const fd = await new Request('http://x', {
          method: 'POST',
          headers: { 'content-type': ct },
          body: raw,
        }).formData();
        for (const [k, v] of fd) {
          if (typeof v === 'string') fields[k] = v;
          else upload = Buffer.from(await v.arrayBuffer());
        }
      } else fields = Object.fromEntries(new URLSearchParams(raw.toString()));
      calls.push({ path: p, fields });
    }
    const t = torrents.get(
      (url.searchParams.get('hash') ?? fields.hash ?? fields.hashes ?? '').toLowerCase(),
    );
    switch (p) {
      case '/app/version':
        return send(200, 'v5.0.1');
      case '/app/preferences':
        return send(200, { save_path: opts.savePath ?? 'D:\\Unsorted' });
      case '/torrents/categories':
        return send(200, categories);
      case '/torrents/createCategory':
        categories[fields.category!] = { name: fields.category, savePath: '' };
        return send(200, '');
      case '/torrents/add': {
        const hash = fields.urls ? magnetInfoHash(fields.urls)! : torrentInfoHash(upload!)!;
        torrents.set(hash, {
          hash,
          name: 'pending',
          state: 'metaDL',
          dlspeed: 0,
          save_path: opts.savePath ?? 'D:\\Unsorted',
          category: fields.category!,
          form: fields,
          files: [],
          pieceSize: MB,
          pieces: [],
        });
        return send(200, 'Ok.');
      }
      case '/torrents/info': {
        const hashes = (url.searchParams.get('hashes') ?? '').split('|');
        return send(
          200,
          hashes
            .map((h) => torrents.get(h))
            .filter(Boolean)
            .map((x) => {
              const wanted = x!.files.filter((f) => f.priority > 0);
              const size = wanted.reduce((n, f) => n + f.size, 0);
              const done = wanted.reduce((n, f) => n + f.size * f.progress, 0);
              return {
                hash: x!.hash,
                name: x!.name,
                state: x!.state,
                progress: size ? done / size : 0,
                dlspeed: x!.dlspeed,
                upspeed: 0,
                eta: x!.dlspeed ? Math.round((size - done) / x!.dlspeed) : 8640000,
                num_seeds: 12,
                num_leechs: 3,
                size,
                total_size: x!.files.reduce((n, f) => n + f.size, 0),
                amount_left: size - done,
                save_path: x!.save_path,
              };
            }),
        );
      }
      case '/torrents/files':
        return t
          ? send(
              200,
              t.files.map((f, index) => ({ index, ...f, piece_range: [0, 0] })),
            )
          : send(404, '');
      case '/torrents/properties':
        return t
          ? send(200, {
              piece_size: t.pieceSize,
              pieces_num: t.pieces.length,
              save_path: t.save_path,
            })
          : send(404, '');
      case '/torrents/pieceStates':
        return t ? send(200, t.pieces) : send(404, '');
      case '/torrents/filePrio':
        for (const i of fields.id!.split('|'))
          t!.files[Number(i)]!.priority = Number(fields.priority);
        return send(200, '');
      case '/torrents/renameFile': {
        const f = t!.files.find((x) => x.name === fields.oldPath);
        if (!f) return send(409, 'Invalid path');
        f.name = fields.newPath!;
        return send(200, '');
      }
      case '/torrents/setLocation':
        if (!opts.accepts || opts.accepts(fields.location!)) t!.save_path = fields.location!;
        return send(200, '');
      case '/torrents/stop':
        t!.state = 'stoppedDL';
        return send(200, '');
      case '/torrents/start':
        t!.state = 'downloading';
        return send(200, '');
      case '/torrents/delete':
        torrents.delete(fields.hashes!);
        return send(200, '');
      default:
        return send(404, 'nope');
    }
  });
  return { server, torrents, calls, categories };
}

/** A tiny but valid single-file .torrent. */
function makeTorrent(name: string): { buf: Buffer; hash: string } {
  const info = `d6:lengthi${3 * MB}e4:name${Buffer.byteLength(name)}:${name}12:piece lengthi${MB}e6:pieces60:${'b'.repeat(60)}e`;
  return {
    buf: Buffer.from(`d8:announce14:http://t.local4:info${info}e`, 'latin1'),
    hash: crypto.createHash('sha1').update(Buffer.from(info, 'latin1')).digest('hex'),
  };
}

const MAGNET_HASH = '1111111111111111111111111111111111111111';
const OLD_TORRENT = makeTorrent('Orbit.1999.1080p.BluRay.x264.mkv');

function startFakeProwlarr() {
  const searches: { query: string; categories: string[]; key: string | undefined }[] = [];
  let base = '';
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://x');
    const key = req.headers['x-api-key'] as string | undefined;
    const json = (data: unknown) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (url.pathname.startsWith('/api/') && key !== 'prowlarr-key') {
      res.writeHead(401);
      return res.end();
    }
    if (url.pathname === '/api/v1/system/status') return json({ version: '1.30.0' });
    if (url.pathname === '/api/v1/indexer')
      return json([{ enable: true }, { enable: true }, { enable: false }]);
    if (url.pathname === '/api/v1/search') {
      searches.push({
        query: url.searchParams.get('query')!,
        categories: url.searchParams.getAll('categories'),
        key,
      });
      return json([
        {
          guid: 'a',
          title: 'Orbit.2022.HDCAM.x264',
          size: 1.4e9,
          indexer: 'One',
          indexerId: 1,
          seeders: 500,
          leechers: 9,
          protocol: 'torrent',
          magnetUrl: 'magnet:?xt=urn:btih:2222222222222222222222222222222222222222',
        },
        {
          guid: 'b',
          title: 'Orbit.1999.1080p.BluRay.x264',
          size: 9e9,
          indexer: 'Two',
          indexerId: 2,
          seeders: 100,
          leechers: 5,
          protocol: 'torrent',
          downloadUrl: `${base}/1/download?apikey=secret-in-link&id=b`,
        },
        {
          guid: 'c',
          title: 'Orbit.2022.2160p.WEB-DL.DDP5.1.Atmos.DV.HEVC-GRP',
          size: 18e9,
          indexer: 'One',
          indexerId: 1,
          seeders: 50,
          leechers: 4,
          protocol: 'torrent',
          magnetUrl: `magnet:?xt=urn:btih:${MAGNET_HASH}&dn=Orbit`,
        },
        {
          guid: 'd',
          title: 'Orbital.Decay.2022.1080p.WEB-DL',
          size: 4e9,
          indexer: 'Two',
          indexerId: 2,
          seeders: 900,
          leechers: 1,
          protocol: 'torrent',
          magnetUrl: 'magnet:?xt=urn:btih:3333333333333333333333333333333333333333',
        },
        {
          guid: 'e',
          title: 'Orbit.2022.1080p.NZB',
          size: 4e9,
          indexer: 'Usenet',
          protocol: 'usenet',
          downloadUrl: `${base}/nzb`,
        },
        {
          guid: 'f',
          title: 'Orbit.2022.1080p.WEB-DL.x264',
          size: 5e9,
          indexer: 'Three',
          indexerId: 3,
          seeders: 20,
          leechers: 2,
          protocol: 'torrent',
          downloadUrl: `${base}/1/download?id=f`,
        },
      ]);
    }
    if (url.pathname === '/1/download') {
      // Indexers answer with the .torrent, or redirect to a magnet.
      if (url.searchParams.get('id') === 'f') {
        res.writeHead(302, {
          location: 'magnet:?xt=urn:btih:4444444444444444444444444444444444444444',
        });
        return res.end();
      }
      res.writeHead(200, { 'content-type': 'application/x-bittorrent' });
      return res.end(OLD_TORRENT.buf);
    }
    res.writeHead(404);
    res.end();
  });
  return {
    server,
    searches,
    setBase: (b: string) => {
      base = b;
    },
  };
}

// ── Integration ──────────────────────────────────────────────────────────

describe('downloads: Prowlarr search → qBittorrent → library', () => {
  let env: TestEnv;
  let tmdb: FakeTmdb;
  const qbit = startFakeQbit();
  const prowlarr = startFakeProwlarr();
  let filmsDir: string;
  let filmsLib: number;
  const api = (
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    payload?: unknown,
    cookie?: string,
  ) =>
    env.app.inject({
      method,
      url,
      headers: { cookie: cookie ?? env.cookie },
      payload: payload as object,
    });

  beforeAll(async () => {
    const qbitUrl = await listen(qbit.server);
    const prowlarrUrl = await listen(prowlarr.server);
    prowlarr.setBase(prowlarrUrl);
    tmdb = await startFakeTmdb();
    env = await createTestEnv({ tmdbApiBase: tmdb.apiBase, tmdbImageBase: tmdb.imageBase });
    env.ctx.settings.setTmdbKey('good-key');
    filmsDir = path.join(env.dir, 'media', 'Films');
    const tvDir = path.join(env.dir, 'media', 'TV');
    fs.mkdirSync(filmsDir, { recursive: true });
    fs.mkdirSync(tvDir, { recursive: true });
    filmsLib = env.ctx.db
      .insert(libraries)
      .values({ name: 'Films', type: 'movies', paths: [filmsDir] })
      .returning()
      .get().id;
    env.ctx.db
      .insert(libraries)
      .values({ name: 'TV', type: 'shows', paths: [tvDir] })
      .returning()
      .get();
    const res = await api('PUT', '/api/downloads/settings', {
      prowlarrUrl: `${prowlarrUrl}/`,
      prowlarrApiKey: 'prowlarr-key',
      qbitUrl,
    });
    expect(res.statusCode, res.body).toBe(200);
  });

  afterAll(async () => {
    await env.close();
    await tmdb.close();
    qbit.server.close();
    prowlarr.server.close();
  });

  it('keeps secrets server-side and defaults the library folders', async () => {
    const s = (await api('GET', '/api/downloads/settings')).json<DownloadSettingsResponse>();
    expect(s).toMatchObject({
      prowlarrApiKeySet: true,
      qbitPasswordSet: false,
      configured: true,
      moviesPath: filmsDir,
      qbitCategory: 'opex',
    });
    expect(s.prowlarrUrl).not.toMatch(/\/$/);
    expect(JSON.stringify(s)).not.toContain('prowlarr-key');
    const bad = await api('PUT', '/api/downloads/settings', {
      moviesPath: path.join(env.dir, 'elsewhere'),
    });
    expect(bad.statusCode).toBe(400);
    const test = (await api('POST', '/api/downloads/test')).json();
    expect(test).toEqual({
      prowlarr: { ok: true, message: 'Prowlarr 1.30.0, 2 indexers', indexers: 2 },
      qbit: {
        ok: true,
        // The fake saves to a folder that doesn't exist here, and no mapping can be worked out.
        message:
          'qBittorrent v5.0.1 · it saves to D:\\Unsorted, which opex can’t see: set the folder mapping below',
        version: 'v5.0.1',
      },
    });
  });

  it('only lets admins search and grab', async () => {
    const u = env.ctx.db
      .insert(users)
      .values({
        username: 'viewer',
        passwordHash: await hashPassword('password123'),
        isAdmin: false,
      })
      .returning()
      .get();
    const cookie = `opex_session=${env.ctx.auth.createSession(u.id, 'vitest').token}`;
    expect(
      (await api('POST', '/api/downloads/search', { kind: 'movie', tmdbId: 900003 }, cookie))
        .statusCode,
    ).toBe(403);
    expect((await api('POST', '/api/downloads', { releaseId: 'x' }, cookie)).statusCode).toBe(403);
    expect((await api('GET', '/api/downloads', undefined, cookie)).statusCode).toBe(200);
  });

  let results: ReleaseSearchResponse;
  it('searches Prowlarr and ranks matching releases first', async () => {
    const res = await api('POST', '/api/downloads/search', { kind: 'movie', tmdbId: 900003 });
    expect(res.statusCode, res.body).toBe(200);
    results = res.json<ReleaseSearchResponse>();
    expect(prowlarr.searches.at(-1)).toEqual({
      query: 'Orbit 2022',
      categories: ['2000'],
      key: 'prowlarr-key',
    });
    expect(results.query).toBe('Orbit 2022');
    expect(results.releases.map((r) => [r.title, r.matches, r.warning])).toEqual([
      ['Orbit.2022.2160p.WEB-DL.DDP5.1.Atmos.DV.HEVC-GRP', true, null],
      ['Orbit.2022.1080p.WEB-DL.x264', true, null],
      ['Orbit.2022.HDCAM.x264', true, 'Cinema recording'],
      ['Orbital.Decay.2022.1080p.WEB-DL', false, 'Different title'],
      ['Orbit.1999.1080p.BluRay.x264', false, 'From 1999'],
    ]);
    expect(results.releases[0]).toMatchObject({
      seeders: 50,
      leechers: 4,
      size: 18e9,
      indexer: 'One',
      quality: { resolution: '2160p', hdr: 'dv' },
    });
    // Download links carry the indexer key: they never reach the browser.
    expect(res.body).not.toContain('apikey');
    expect(res.body).not.toContain('magnet:');
  });

  let dl: DownloadInfo;
  let local: string;
  it('sends the pick to qBittorrent: own category, sequential, first and last pieces first', async () => {
    const res = await api('POST', '/api/downloads', { releaseId: results.releases[0]!.id });
    expect(res.statusCode, res.body).toBe(200);
    dl = res.json<DownloadInfo>();
    expect(dl).toMatchObject({
      kind: 'movie',
      tmdbId: 900003,
      title: 'Orbit',
      year: 2022,
      state: 'adding',
      releaseTitle: 'Orbit.2022.2160p.WEB-DL.DDP5.1.Atmos.DV.HEVC-GRP',
    });
    expect(qbit.categories.opex).toBeTruthy();
    const t = qbit.torrents.get(MAGNET_HASH)!;
    expect(t.form).toMatchObject({
      category: 'opex',
      sequentialDownload: 'true',
      firstLastPiecePrio: 'true',
      autoTMM: 'false',
    });
    expect(
      (await api('POST', '/api/downloads', { releaseId: results.releases[0]!.id })).statusCode,
    ).toBe(409);
  });

  it('renames and moves the files into the library once the file list is known', async () => {
    await env.ctx.downloads.pollNow();
    expect(env.ctx.db.select().from(downloads).get()).toMatchObject({
      state: 'metadata',
      placed: false,
    });

    const t = qbit.torrents.get(MAGNET_HASH)!;
    t.state = 'downloading';
    t.name = 'Orbit.2022.2160p.WEB-DL.DDP5.1.Atmos.DV.HEVC-GRP';
    t.files = [
      { name: `${t.name}/${t.name}.mkv`, size: 4 * MB, progress: 0, priority: 1 },
      { name: `${t.name}/Sample/sample.mkv`, size: 1024, progress: 0, priority: 1 },
      { name: `${t.name}/Subs/2_English.srt`, size: 2048, progress: 0, priority: 1 },
      { name: `${t.name}/RARBG.txt`, size: 10, progress: 0, priority: 1 },
    ];
    t.pieces = [0, 0, 0, 0, 0];
    await env.ctx.downloads.pollNow();

    const folder = path.join(filmsDir, 'Orbit (2022) {tmdb-900003}');
    expect(t.save_path).toBe(folder);
    expect(t.files.map((f) => [f.name, f.priority])).toEqual([
      ['Orbit (2022).mkv', 1],
      [`${t.name}/Sample/sample.mkv`, 0],
      ['Orbit (2022).eng.srt', 1],
      [`${t.name}/RARBG.txt`, 0],
    ]);
    local = path.join(folder, 'Orbit (2022).mkv');
    expect(env.ctx.downloads.isHeld(local)).toBe(true);
    expect(env.ctx.downloads.isPartial(local)).toBe(true);
    const info = (await api('GET', '/api/downloads')).json<DownloadInfo[]>()[0]!;
    expect(info).toMatchObject({ state: 'downloading', targetPath: folder, seeds: 12 });
    expect(info.files).toHaveLength(1);
    expect(info.files[0]).toMatchObject({
      path: local,
      canWatch: false,
      watchNote: 'Waiting for the start of the file',
    });

    // A scan meanwhile leaves the half-written file alone.
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(local, Buffer.alloc(4096));
    await scanLibrary(env.ctx, filmsLib, 'incremental');
    expect(
      env.ctx.db
        .select()
        .from(mediaFiles)
        .all()
        .filter((m) => m.path === local),
    ).toHaveLength(0);
  });

  it('adds the file to the library once its start is on disk; reading it waits for the end', async () => {
    const t = qbit.torrents.get(MAGNET_HASH)!;
    const scansBefore = env.ctx.db
      .select()
      .from(jobs)
      .all()
      .filter((j) => j.type === 'scan').length;
    expect(env.ctx.downloads.probeShouldWait(local)).toBe(true);
    // Start in, end (piece 3) not yet: in the library, but ffprobe holds off.
    t.pieces = [2, 2, 0, 0, 0];
    t.files[0]!.progress = 0.5;
    await env.ctx.downloads.pollNow();
    expect(env.ctx.downloads.isHeld(local)).toBe(false);
    expect(env.ctx.downloads.probeShouldWait(local)).toBe(true);
    expect((await api('GET', '/api/downloads')).json<DownloadInfo[]>()[0]!.files[0]).toMatchObject({
      canWatch: false,
      watchNote: 'Waiting for the end of the file',
    });
    // The end arrives: it can be read now.
    t.pieces = [2, 2, 0, 2, 0];
    t.files[0]!.progress = 0.66;
    await env.ctx.downloads.pollNow();
    expect(env.ctx.downloads.probeShouldWait(local)).toBe(false);
    expect(env.ctx.downloads.isPartial(local)).toBe(true);
    const scans = env.ctx.db
      .select()
      .from(jobs)
      .all()
      .filter((j) => j.type === 'scan');
    expect(scans.length).toBeGreaterThan(scansBefore);
    expect(scans.at(-1)!.payload).toMatchObject({ libraryId: filmsLib });
  });

  it('lets you watch only when the rest arrives 5 minutes before playback needs it', async () => {
    // What the scan + probe would have done.
    const item = env.ctx.db
      .insert(items)
      .values({
        libraryId: filmsLib,
        kind: 'movie',
        title: 'Orbit',
        sortTitle: 'Orbit',
        year: 2022,
        tmdbId: 900003,
        matchState: 'matched',
      })
      .returning()
      .get();
    env.ctx.db
      .insert(mediaFiles)
      .values({
        libraryId: filmsLib,
        itemId: item.id,
        path: local,
        size: 4 * MB,
        mtime: 1,
        probeState: 'done',
        duration: 3600,
      })
      .run();
    const t = qbit.torrents.get(MAGNET_HASH)!;
    const left = Math.round(4 * MB * (1 - 0.66));
    t.dlspeed = Math.ceil(left / 3000); // ~3000 s left + 300 s buffer < 3600 s
    await env.ctx.downloads.pollNow();
    let info = (await api('GET', `/api/items/${item.id}/downloads`)).json<DownloadInfo[]>()[0]!;
    expect(info.itemId).toBe(item.id);
    expect(info.files[0]).toMatchObject({
      itemId: item.id,
      runtimeS: 3600,
      canWatch: true,
      watchNote: null,
    });
    expect(env.ctx.downloads.watchCheck(local)).toEqual({ canWatch: true, note: null });

    t.dlspeed = Math.ceil(left / 4000); // ~4000 s left: 700 s too slow
    await env.ctx.downloads.pollNow();
    info = (await api('GET', `/api/items/${item.id}/downloads`)).json<DownloadInfo[]>()[0]!;
    expect(info.files[0]!.canWatch).toBe(false);
    expect(info.files[0]!.watchNote).toMatch(/^Ready to watch in about 1[12] min$/);
  });

  it('makes reads of a downloading file wait for their pieces', async () => {
    fs.mkdirSync(path.dirname(local), { recursive: true });
    const data = crypto.randomBytes(4 * MB);
    fs.writeFileSync(local, data);
    const t = qbit.torrents.get(MAGNET_HASH)!;
    t.pieces = [2, 0, 0, 2, 0];
    // Piece states are cached for a second.
    await new Promise((r) => setTimeout(r, 1100));
    const chunks: Buffer[] = [];
    const stream = env.ctx.downloads.gatedStream(local, 0, 4 * MB - 1);
    let done = false;
    const finished = new Promise<void>((resolve, reject) => {
      stream.on('data', (c: Buffer) => chunks.push(c));
      stream.on('end', () => {
        done = true;
        resolve();
      });
      stream.on('error', reject);
    });
    await new Promise((r) => setTimeout(r, 1500));
    // Only the first piece has arrived.
    expect(done).toBe(false);
    expect(Buffer.concat(chunks).length).toBe(MB);
    t.pieces = [2, 2, 2, 2, 0];
    await finished;
    expect(Buffer.concat(chunks).equals(data)).toBe(true);
  });

  it('finishes: stops gating and rescans', async () => {
    const t = qbit.torrents.get(MAGNET_HASH)!;
    for (const f of t.files) if (f.priority > 0) f.progress = 1;
    t.state = 'stalledUP';
    await env.ctx.downloads.pollNow();
    const info = (await api('GET', '/api/downloads')).json<DownloadInfo[]>()[0]!;
    expect(info).toMatchObject({ state: 'completed', progress: 1, etaS: 0 });
    expect(info.completedAt).toBeTruthy();
    expect(info.files[0]!.canWatch).toBe(true);
    expect(env.ctx.downloads.isPartial(local)).toBe(false);
    expect(env.ctx.downloads.watchCheck(local)).toBeNull();
  });

  it('never overwrites a file already in the library', async () => {
    const res = await api('POST', '/api/downloads', {
      releaseId: results.releases.find((r) => r.title.startsWith('Orbit.1999'))!.id,
    });
    expect(res.statusCode, res.body).toBe(200);
    const t = qbit.torrents.get(OLD_TORRENT.hash)!;
    expect(t).toBeTruthy();
    t.state = 'downloading';
    t.files = [
      { name: 'Orbit.1999.1080p.BluRay.x264.mkv', size: 3 * MB, progress: 0, priority: 1 },
    ];
    t.pieces = [0, 0, 0];
    await env.ctx.downloads.pollNow();
    const row = env.ctx.db
      .select()
      .from(downloads)
      .all()
      .find((d) => d.hash === OLD_TORRENT.hash)!;
    expect(row).toMatchObject({
      state: 'error',
      error: 'Those files are already in your library',
      placed: false,
    });
    expect(t.state).toBe('stoppedDL');
    expect(t.save_path).toBe('D:\\Unsorted');
    expect(t.files[0]!.name).toBe('Orbit.1999.1080p.BluRay.x264.mkv');
  });

  it('follows an indexer redirect to a magnet link', async () => {
    const res = await api('POST', '/api/downloads', {
      releaseId: results.releases.find((r) => r.title === 'Orbit.2022.1080p.WEB-DL.x264')!.id,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(qbit.torrents.has('4444444444444444444444444444444444444444')).toBe(true);
  });

  it('removes a download, with its files when asked', async () => {
    const row = env.ctx.db
      .select()
      .from(downloads)
      .all()
      .find((d) => d.hash === OLD_TORRENT.hash)!;
    const res = await api('DELETE', `/api/downloads/${row.id}?deleteFiles=1`);
    expect(res.statusCode, res.body).toBe(200);
    expect(qbit.calls.at(-1)).toEqual({
      path: '/torrents/delete',
      fields: { hashes: OLD_TORRENT.hash, deleteFiles: 'true' },
    });
    expect(qbit.torrents.has(OLD_TORRENT.hash)).toBe(false);
    expect(
      env.ctx.db
        .select()
        .from(downloads)
        .all()
        .some((d) => d.id === row.id),
    ).toBe(false);
  });

  it('reports a torrent removed from qBittorrent behind its back', async () => {
    const row = env.ctx.db
      .select()
      .from(downloads)
      .all()
      .find((d) => d.hash === '4444444444444444444444444444444444444444')!;
    qbit.torrents.delete(row.hash);
    env.ctx.db
      .update(downloads)
      .set({ addedAt: new Date(Date.now() - 120_000).toISOString() })
      .run();
    await env.ctx.downloads.pollNow();
    expect(
      env.ctx.db
        .select()
        .from(downloads)
        .all()
        .find((d) => d.id === row.id),
    ).toMatchObject({ state: 'error', error: 'It’s no longer in qBittorrent' });
  });

  it('answers a double-clicked grab with "already downloading", not a server error', async () => {
    const id = results.releases.find((r) => r.title === 'Orbital.Decay.2022.1080p.WEB-DL')!.id;
    const [a, b] = await Promise.all([api('POST', '/api/downloads', { releaseId: id }), api('POST', '/api/downloads', { releaseId: id })]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    const row = env.ctx.db
      .select()
      .from(downloads)
      .all()
      .find((d) => d.hash === '3333333333333333333333333333333333333333')!;
    expect((await api('DELETE', `/api/downloads/${row.id}`)).statusCode).toBe(200);
  });
});

describe('downloads: qBittorrent sees the drive under another path (opex in Docker)', () => {
  let env: TestEnv;
  let tmdb: FakeTmdb;
  // qBittorrent on Windows: "Q:\Media" is opex's <tmp>/media. It ignores paths it can't use.
  const qbit = startFakeQbit({
    savePath: 'Q:\\Media\\0-Unsorted',
    accepts: (loc) => /^Q:\\Media\\/.test(loc),
  });
  const prowlarr = startFakeProwlarr();
  let mediaDir: string;
  let filmsDir: string;
  const api = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
    env.app.inject({ method, url, headers: { cookie: env.cookie }, payload: payload as object });

  beforeAll(async () => {
    const qbitUrl = await listen(qbit.server);
    const prowlarrUrl = await listen(prowlarr.server);
    prowlarr.setBase(prowlarrUrl);
    tmdb = await startFakeTmdb();
    env = await createTestEnv({ tmdbApiBase: tmdb.apiBase, tmdbImageBase: tmdb.imageBase });
    env.ctx.settings.setTmdbKey('good-key');
    mediaDir = path.join(env.dir, 'media');
    filmsDir = path.join(mediaDir, 'Films');
    fs.mkdirSync(filmsDir, { recursive: true });
    fs.mkdirSync(path.join(mediaDir, '0-Unsorted'), { recursive: true });
    env.ctx.db
      .insert(libraries)
      .values({ name: 'Films', type: 'movies', paths: [filmsDir] })
      .run();
    const res = await api('PUT', '/api/downloads/settings', {
      prowlarrUrl,
      prowlarrApiKey: 'prowlarr-key',
      qbitUrl,
    });
    expect(res.statusCode, res.body).toBe(200);
  });

  afterAll(async () => {
    await env.close();
    await tmdb.close();
    qbit.server.close();
    prowlarr.server.close();
  });

  it('works out the folder mapping when testing the connection', async () => {
    const r = (await api('POST', '/api/downloads/test')).json<{ qbit: { message: string } }>();
    expect(r.qbit.message).toContain('folders: Q:\\Media = ');
    expect(env.ctx.downloads.settings()).toMatchObject({
      remotePathPrefix: 'Q:\\Media',
      localPathPrefix: mediaDir,
    });
  });

  it('moves the download to qBittorrent’s path for the library folder, and checks it moved', async () => {
    // Forget the mapping: placement has to work it out again by itself.
    await api('PUT', '/api/downloads/settings', { remotePathPrefix: '', localPathPrefix: '' });
    const search = (
      await api('POST', '/api/downloads/search', { kind: 'movie', tmdbId: 900003 })
    ).json<ReleaseSearchResponse>();
    const rel = search.releases.find((r) => r.title.startsWith('Orbit.2022.2160p'))!;
    expect((await api('POST', '/api/downloads', { releaseId: rel.id })).statusCode).toBe(200);
    const t = qbit.torrents.get(MAGNET_HASH)!;
    t.state = 'downloading';
    t.name = 'Orbit.2022.2160p.WEB-DL.DV.HEVC-GRP.mkv';
    t.files = [{ name: t.name, size: 3 * MB, progress: 0, priority: 1 }];
    t.pieces = [2, 2, 2];
    await env.ctx.downloads.pollNow();

    expect(t.save_path).toBe('Q:\\Media\\Films\\Orbit (2022) {tmdb-900003}');
    const local = path.join(filmsDir, 'Orbit (2022) {tmdb-900003}', 'Orbit (2022).mkv');
    // Not on disk under opex's path yet: it isn't added to the library.
    expect(env.ctx.downloads.isHeld(local)).toBe(true);
    fs.mkdirSync(path.dirname(local), { recursive: true });
    fs.writeFileSync(local, Buffer.alloc(1024));
    await env.ctx.downloads.pollNow();
    expect(env.ctx.downloads.isHeld(local)).toBe(false);
    const info = (await api('GET', '/api/downloads')).json<DownloadInfo[]>()[0]!;
    expect(info).toMatchObject({ state: 'downloading', error: null });
  });

  it('says so when qBittorrent won’t move it, and moves it once it can', async () => {
    const t = qbit.torrents.get(MAGNET_HASH)!;
    // As if opex had asked for a path qBittorrent can't use and it stayed put.
    t.save_path = 'Q:\\Media\\0-Unsorted';
    await api('PUT', '/api/downloads/settings', {
      remotePathPrefix: 'Z:\\Nowhere',
      localPathPrefix: mediaDir,
    });
    const id = env.ctx.db.select().from(downloads).get()!.id;
    env.ctx.downloads['live'].get(id)!.movedAt = 0;
    await env.ctx.downloads.pollNow();
    let info = (await api('GET', '/api/downloads')).json<DownloadInfo[]>()[0]!;
    expect(info.state).toBe('error');
    expect(info.error).toMatch(
      /hasn’t moved it into the library yet \(it’s still in Q:\\Media\\0-Unsorted\)/,
    );
    expect(t.save_path).toBe('Q:\\Media\\0-Unsorted');

    // Mapping fixed: the next tries put it in place and the warning goes.
    await api('PUT', '/api/downloads/settings', { remotePathPrefix: 'Q:\\Media' });
    env.ctx.downloads['live'].get(id)!.movedAt = 0;
    await env.ctx.downloads.pollNow();
    await env.ctx.downloads.pollNow();
    expect(t.save_path).toBe('Q:\\Media\\Films\\Orbit (2022) {tmdb-900003}');
    info = (await api('GET', '/api/downloads')).json<DownloadInfo[]>()[0]!;
    expect(info).toMatchObject({ state: 'downloading', error: null });
  });
  it('moves a download that finished before it reached the library, then adds it', async () => {
    const t = qbit.torrents.get(MAGNET_HASH)!;
    const row = env.ctx.db.select().from(downloads).get()!;
    const local = row.files![0]!.local;
    // Finished while qBittorrent still had it in 0-Unsorted (as an older opex left it).
    t.save_path = 'Q:\\Media\\0-Unsorted';
    for (const x of t.files) x.progress = 1;
    t.state = 'stalledUP';
    fs.rmSync(local);
    env.ctx.db
      .update(downloads)
      .set({ state: 'completed', progress: 1, completedAt: new Date().toISOString() })
      .run();
    env.ctx.downloads['live'].get(row.id)!.movedAt = 0;
    await env.ctx.downloads.pollNow();
    expect(t.save_path).toBe('Q:\\Media\\Films\\Orbit (2022) {tmdb-900003}');

    // A scan already queued for the library absorbs new ones, so watch the request itself.
    const scan = vi.spyOn(env.ctx.library, 'scan');
    fs.writeFileSync(local, Buffer.alloc(1024));
    await env.ctx.downloads.pollNow();
    expect(scan).toHaveBeenCalledTimes(1);
    // Now in place: it's no longer checked.
    await env.ctx.downloads.pollNow();
    expect(scan).toHaveBeenCalledTimes(1);
    scan.mockRestore();
  });
});

describe('downloads: left where the torrent client saves them', () => {
  let env: TestEnv;
  let tmdb: FakeTmdb;
  let downloadsDir: string;
  const qbit = startFakeQbit();
  const prowlarr = startFakeProwlarr();
  const api = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
    env.app.inject({ method, url, headers: { cookie: env.cookie }, payload: payload as object });

  beforeAll(async () => {
    const qbitUrl = await listen(qbit.server);
    const prowlarrUrl = await listen(prowlarr.server);
    prowlarr.setBase(prowlarrUrl);
    tmdb = await startFakeTmdb();
    env = await createTestEnv({ tmdbApiBase: tmdb.apiBase, tmdbImageBase: tmdb.imageBase });
    env.ctx.settings.setTmdbKey('good-key');
    const filmsDir = path.join(env.dir, 'media', 'Films');
    downloadsDir = path.join(env.dir, 'media', 'Downloads');
    fs.mkdirSync(filmsDir, { recursive: true });
    fs.mkdirSync(downloadsDir, { recursive: true });
    // The client's download folder is one of the film library's folders.
    env.ctx.db.insert(libraries).values({ name: 'Films', type: 'movies', paths: [filmsDir, downloadsDir] }).run();
    const res = await api('PUT', '/api/downloads/settings', { prowlarrUrl, prowlarrApiKey: 'prowlarr-key', qbitUrl, organize: 'leave' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<DownloadSettingsResponse>().organize).toBe('leave');
  });

  afterAll(async () => {
    await env.close();
    await tmdb.close();
    qbit.server.close();
    prowlarr.server.close();
  });

  it('keeps the client’s names and folder, skips the junk, and tracks the file there', async () => {
    const results = (await api('POST', '/api/downloads/search', { kind: 'movie', tmdbId: 900003 })).json<ReleaseSearchResponse>();
    expect((await api('POST', '/api/downloads', { releaseId: results.releases[0]!.id })).statusCode).toBe(200);
    const t = qbit.torrents.get(MAGNET_HASH)!;
    t.save_path = downloadsDir;
    t.state = 'downloading';
    t.name = 'Orbit.2022.2160p.WEB-DL.DDP5.1.Atmos.DV.HEVC-GRP';
    t.files = [
      { name: `${t.name}/${t.name}.mkv`, size: 4 * MB, progress: 0, priority: 1 },
      { name: `${t.name}/Sample/sample.mkv`, size: 1024, progress: 0, priority: 1 },
    ];
    t.pieces = [0, 0, 0, 0, 0];
    await env.ctx.downloads.pollNow();

    expect(t.save_path).toBe(downloadsDir);
    expect(t.files.map((f) => [f.name, f.priority])).toEqual([
      [`${t.name}/${t.name}.mkv`, 1],
      [`${t.name}/Sample/sample.mkv`, 0],
    ]);
    const local = path.join(downloadsDir, t.name, `${t.name}.mkv`);
    expect(env.ctx.db.select().from(downloads).get()).toMatchObject({ placed: true, targetPath: downloadsDir, error: null });
    expect(env.ctx.downloads.isHeld(local)).toBe(true);
  });

  it('says so when the client saves outside the libraries', async () => {
    await api('PUT', '/api/downloads/settings', { organize: 'leave' });
    const row = env.ctx.db.select().from(downloads).get()!;
    env.ctx.db.update(downloads).set({ placed: false, targetPath: null, files: null }).run();
    const t = qbit.torrents.get(MAGNET_HASH)!;
    t.save_path = path.join(env.dir, 'elsewhere');
    await env.ctx.downloads.pollNow();
    const after = env.ctx.db.select().from(downloads).get()!;
    expect(after.id).toBe(row.id);
    expect(after.state).toBe('error');
    expect(after.error).toMatch(/isn’t in a library/);
  });
});
