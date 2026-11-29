import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { parseTorznab, JackettClient } from '../src/downloads/indexers';
import { DelugeClient, piecesFromFiles, TransmissionClient, UTorrentClient } from '../src/downloads/torrentClients';

const servers: http.Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

async function serve(handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void): Promise<string> {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => handler(req, body, res));
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const json = (res: http.ServerResponse, v: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(200, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(v));
};

const HASH = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

describe('Transmission', () => {
  it('does the session handshake, adds, lists in qBittorrent’s terms and reads pieces', async () => {
    const calls: string[] = [];
    const url = await serve((req, body, res) => {
      if (req.headers['x-transmission-session-id'] !== 'sess') {
        res.writeHead(409, { 'X-Transmission-Session-Id': 'sess' });
        return res.end();
      }
      const { method, arguments: args } = JSON.parse(body) as { method: string; arguments: Record<string, unknown> };
      calls.push(method);
      if (method === 'torrent-add') return json(res, { result: 'success', arguments: { 'torrent-added': { hashString: HASH } } });
      if (method === 'torrent-get' && (args.fields as string[]).includes('pieces'))
        return json(res, { result: 'success', arguments: { torrents: [{ hashString: HASH, pieceCount: 10, pieces: Buffer.from([0b11000000, 0b01000000]).toString('base64') }] } });
      if (method === 'torrent-get')
        return json(res, {
          result: 'success',
          arguments: {
            torrents: [{ hashString: HASH.toUpperCase(), name: 'Film', status: 4, percentDone: 0.5, rateDownload: 1000, rateUpload: 0, eta: 60, peersSendingToUs: 3, peersGettingFromUs: 1, sizeWhenDone: 100, totalSize: 100, leftUntilDone: 50, downloadDir: '/downloads', error: 0, metadataPercentComplete: 1 }],
          },
        });
      return json(res, { result: 'success', arguments: {} });
    });
    const tr = new TransmissionClient(url, '', '');
    await tr.add({ magnet: `magnet:?xt=urn:btih:${HASH}` }, { category: 'opex', tags: 'opex' });
    const [t] = await tr.torrents([HASH]);
    expect(t).toMatchObject({ hash: HASH, state: 'downloading', progress: 0.5, save_path: '/downloads', num_seeds: 3 });
    expect(await tr.pieceStates(HASH)).toEqual([2, 2, 0, 0, 0, 0, 0, 0, 0, 2]);
    expect(calls).toContain('torrent-add');
  });
});

describe('Deluge', () => {
  it('signs in, connects to the daemon and maps states and files', async () => {
    const url = await serve((req, body, res) => {
      const { method, id } = JSON.parse(body) as { method: string; id: number };
      const ok = (result: unknown) => json(res, { result, error: null, id }, method === 'auth.login' ? { 'set-cookie': '_session_id=abc; Path=/' } : {});
      if (method !== 'auth.login' && req.headers.cookie !== '_session_id=abc') return json(res, { result: null, error: { message: 'Not authenticated', code: 1 }, id });
      if (method === 'auth.login') return ok(true);
      if (method === 'web.connected') return ok(false);
      if (method === 'web.get_hosts') return ok([['host1', '127.0.0.1', 58846, 'Online']]);
      if (method === 'web.connect') return ok(null);
      if (method === 'core.get_torrents_status')
        return ok({
          [HASH]: { name: 'Show S01', state: 'Seeding', progress: 100, download_payload_rate: 0, upload_payload_rate: 5, eta: 0, num_seeds: 1, num_peers: 2, total_wanted: 10, total_size: 10, total_done: 10, save_path: '/dl', files: [{ index: 0, path: 'Show S01/e1.mkv', size: 10 }], file_progress: [1], file_priorities: [1] },
        });
      return ok(null);
    });
    const dl = new DelugeClient(url, 'deluge');
    const [t] = await dl.torrents([HASH]);
    expect(t).toMatchObject({ hash: HASH, state: 'uploading', progress: 1, save_path: '/dl' });
    expect(await dl.files(HASH)).toEqual([{ index: 0, name: 'Show S01/e1.mkv', size: 10, progress: 1, priority: 1 }]);
  });
});

describe('µTorrent / BitTorrent', () => {
  it('uses the token and can’t rename or move', async () => {
    const url = await serve((req, _body, res) => {
      if (req.url?.startsWith('/gui/token.html')) {
        res.writeHead(200, { 'set-cookie': 'GUID=x; path=/' });
        return res.end("<html><div id='token' style='display:none;'>tok123</div></html>");
      }
      const q = new URL(req.url!, 'http://x').searchParams;
      if (q.get('token') !== 'tok123') {
        res.writeHead(400);
        return res.end();
      }
      if (q.get('list') === '1') {
        const row = [HASH.toUpperCase(), 1 | 128, 'Film', 100, 1000, 100, 0, 0, 0, 0, 0, 'opex', 0, 0, 2, 0, 0, 0, 0];
        row[26] = 'D:\\Downloads\\Film';
        return json(res, { build: 46000, torrents: [row] });
      }
      return json(res, {});
    });
    const ut = new UTorrentClient(url, 'admin', 'pw');
    const [t] = await ut.torrents([HASH]);
    expect(t).toMatchObject({ hash: HASH, progress: 1, state: 'uploading', content_path: 'D:\\Downloads\\Film' });
    expect(ut.canOrganize).toBe(false);
    await expect(ut.setLocation()).rejects.toThrow(/can’t move/);
  });
});

describe('pieces from file progress', () => {
  it('marks the downloaded start of each file, and finished files whole', () => {
    expect(piecesFromFiles([{ size: 40, progress: 0.5 }, { size: 20, progress: 1 }], 10)).toEqual([2, 2, 0, 0, 2, 2]);
  });
});

const TORZNAB = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:torznab="http://torznab.com/schemas/2015/feed"><channel>
<item>
  <title>Harbour Lights S01 1080p WEB-DL &amp; Extras</title>
  <guid>https://indexer.example/t/1</guid>
  <jackettindexer id="one">Indexer One</jackettindexer>
  <link>http://127.0.0.1:9117/dl/one/?jackett_apikey=k&amp;file=x</link>
  <size>1073741824</size>
  <pubDate>Mon, 23 Nov 2026 10:00:00 +0000</pubDate>
  <torznab:attr name="category" value="5000" />
  <torznab:attr name="seeders" value="42" />
  <torznab:attr name="peers" value="50" />
  <torznab:attr name="magneturl" value="magnet:?xt=urn:btih:${HASH}&amp;dn=x" />
</item>
</channel></rss>`;

describe('Jackett (Torznab)', () => {
  it('reads releases from the feed', () => {
    const [r] = parseTorznab(TORZNAB);
    expect(r).toMatchObject({
      title: 'Harbour Lights S01 1080p WEB-DL & Extras',
      indexer: 'Indexer One',
      size: 1073741824,
      seeders: 42,
      leechers: 8,
      magnetUrl: `magnet:?xt=urn:btih:${HASH}&dn=x`,
      categories: [{ id: 5000 }],
    });
    expect(r!.downloadUrl).toContain('/dl/one/');
  });

  it('searches every configured indexer and reports a bad key', async () => {
    const url = await serve((req, _b, res) => {
      const q = new URL(req.url!, 'http://x').searchParams;
      res.writeHead(200, { 'content-type': 'application/xml' });
      if (q.get('apikey') !== 'good') return res.end('<error code="100" description="Invalid API Key" />');
      if (q.get('t') === 'indexers') return res.end('<indexers><indexer id="one" configured="true"></indexer><indexer id="two" configured="true"></indexer></indexers>');
      return res.end(TORZNAB);
    });
    expect(await new JackettClient(url, 'good').indexerCount()).toBe(2);
    expect(await new JackettClient(url, 'good').search('Harbour Lights', [5000])).toHaveLength(1);
    await expect(new JackettClient(url, 'bad').search('x', [5000])).rejects.toThrow(/refused the API key/);
  });
});
