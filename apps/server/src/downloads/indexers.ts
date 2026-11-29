/**
 * Where releases are searched: Prowlarr (clients.ts) or Jackett, through Jackett's Torznab
 * feed for all its configured indexers. Both answer in Prowlarr's release shape.
 */
import { ServiceError, type ProwlarrRelease } from './clients';

export type SearchProviderKind = 'prowlarr' | 'jackett';

export interface ReleaseSearch {
  readonly name: string;
  status(): Promise<{ version: string }>;
  indexerCount(): Promise<number>;
  /** Categories: 2000 = films, 5000 = TV. */
  search(query: string, categories: number[]): Promise<ProwlarrRelease[]>;
  fetchTorrent(downloadUrl: string): Promise<{ magnet: string } | { torrent: Buffer }>;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) =>
      e[0] === '#' ? String.fromCodePoint(e[1]?.toLowerCase() === 'x' ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1))) : (ENTITIES[e.toLowerCase()] ?? m),
    )
    .trim();

const tag = (xml: string, name: string) => {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(xml);
  return m ? decode(m[1]!) : undefined;
};
const attrOf = (el: string, name: string) => {
  const m = new RegExp(`\\s${name}="([^"]*)"`, 'i').exec(el);
  return m ? decode(m[1]!) : undefined;
};

/** Releases from a Torznab RSS answer (Jackett, or any Torznab feed). */
export function parseTorznab(xml: string): ProwlarrRelease[] {
  const out: ProwlarrRelease[] = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const item = m[1]!;
    const attrs = new Map<string, string>();
    const cats: { id: number }[] = [];
    for (const a of item.matchAll(/<torznab:attr\s[^>]*\/?>/gi)) {
      const name = attrOf(a[0], 'name');
      const value = attrOf(a[0], 'value');
      if (!name || value === undefined) continue;
      if (name === 'category') cats.push({ id: Number(value) });
      else attrs.set(name, value);
    }
    const enclosure = /<enclosure\s[^>]*\/?>/i.exec(item)?.[0];
    const link = tag(item, 'link') ?? (enclosure ? attrOf(enclosure, 'url') : undefined);
    const magnet = attrs.get('magneturl') ?? (link?.startsWith('magnet:') ? link : undefined);
    const indexerEl = /<jackettindexer\s[^>]*>([\s\S]*?)<\/jackettindexer>/i.exec(item);
    const title = tag(item, 'title');
    if (!title) continue;
    const size = Number(tag(item, 'size') ?? attrs.get('size') ?? (enclosure ? attrOf(enclosure, 'length') : NaN));
    const seeders = Number(attrs.get('seeders'));
    const peers = Number(attrs.get('peers'));
    out.push({
      guid: tag(item, 'guid') ?? link ?? title,
      title,
      size: Number.isFinite(size) ? size : undefined,
      indexer: indexerEl ? decode(indexerEl[1]!) : undefined,
      seeders: Number.isFinite(seeders) ? seeders : undefined,
      leechers: Number.isFinite(peers) && Number.isFinite(seeders) ? Math.max(0, peers - seeders) : undefined,
      publishDate: tag(item, 'pubDate'),
      downloadUrl: link && !link.startsWith('magnet:') ? link : undefined,
      magnetUrl: magnet,
      infoUrl: tag(item, 'comments'),
      protocol: 'torrent',
      categories: cats,
    });
  }
  return out;
}

export class JackettClient implements ReleaseSearch {
  readonly name = 'Jackett';

  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
  ) {}

  private async torznab(params: Record<string, string>, timeoutMs = 20_000): Promise<string> {
    const qs = new URLSearchParams({ apikey: this.apiKey, ...params });
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/api/v2.0/indexers/all/results/torznab/api?${qs}`, { signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      const e = err as { name?: string; cause?: { code?: string } };
      throw new ServiceError(
        'prowlarr',
        e.name === 'TimeoutError' ? 'Jackett didn’t answer in time' : e.cause?.code === 'ECONNREFUSED' ? 'Jackett isn’t running at that address' : `Jackett: ${(err as Error).message}`,
      );
    }
    const text = await res.text();
    if (res.status === 401 || /<error\s[^>]*code="100"/i.test(text)) throw new ServiceError('prowlarr', 'Jackett refused the API key', 401);
    if (!res.ok) throw new ServiceError('prowlarr', `Jackett answered ${res.status}`, res.status);
    const err = /<error\s[^>]*description="([^"]*)"/i.exec(text);
    if (err) throw new ServiceError('prowlarr', `Jackett: ${decode(err[1]!)}`);
    return text;
  }

  async status(): Promise<{ version: string }> {
    const caps = await this.torznab({ t: 'caps' });
    return { version: attrOf(/<server\s[^>]*>/i.exec(caps)?.[0] ?? '', 'version') ?? '' };
  }

  async indexerCount(): Promise<number> {
    const xml = await this.torznab({ t: 'indexers', configured: 'true' });
    return [...xml.matchAll(/<indexer\s/gi)].length;
  }

  async search(query: string, categories: number[]): Promise<ProwlarrRelease[]> {
    return parseTorznab(await this.torznab({ t: 'search', q: query, cat: categories.join(','), limit: '200' }, 90_000));
  }

  async fetchTorrent(downloadUrl: string): Promise<{ magnet: string } | { torrent: Buffer }> {
    let link = downloadUrl;
    for (let hop = 0; hop < 4; hop++) {
      if (link.startsWith('magnet:')) return { magnet: link };
      // Jackett's own links carry its key already; never add anything for another site.
      const res = await fetch(link, { redirect: 'manual', signal: AbortSignal.timeout(30_000) }).catch((err: unknown) => {
        throw new ServiceError('prowlarr', `Jackett: ${(err as Error).message}`);
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) throw new ServiceError('prowlarr', 'The indexer sent an empty redirect');
        link = new URL(loc, link).toString();
        continue;
      }
      if (!res.ok) throw new ServiceError('prowlarr', `The indexer answered ${res.status} for the torrent`, res.status);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 20 * 1024 * 1024) throw new ServiceError('prowlarr', 'That torrent file is too big');
      return { torrent: buf };
    }
    throw new ServiceError('prowlarr', 'Too many redirects fetching the torrent');
  }
}
