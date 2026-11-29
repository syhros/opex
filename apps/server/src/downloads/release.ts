/**
 * Release names ("Show.Name.S02.2160p.WEB-DL.DDP5.1.Atmos.DV.HEVC-GRP"): quality, the
 * season / episode they hold, and whether they are the title that was searched for.
 */
import type { ReleaseHdr, ReleaseQuality, ReleaseResolution, ReleaseSource } from '@opex/shared';
import { matchEpisode, normalizeTitleKey, parseName } from '../library/parser';

const sep = (re: string) => new RegExp(`(?:^|[\\s.\\-_\\[(])(?:${re})(?=$|[\\s.\\-_\\])])`, 'i');

const RESOLUTIONS: [RegExp, ReleaseResolution][] = [
  [sep('2160p|4k|uhd'), '2160p'],
  [sep('1080[pi]'), '1080p'],
  [sep('720p'), '720p'],
  [sep('576p'), '576p'],
  [sep('480p|sd'), '480p'],
];

const SOURCES: [RegExp, ReleaseSource][] = [
  [sep('remux|bdremux'), 'remux'],
  [sep('blu-?ray|bdrip|brrip|bd25|bd50'), 'bluray'],
  [sep('web-?dl|web'), 'web-dl'],
  [sep('web-?rip'), 'webrip'],
  [sep('hdtv|pdtv|dsr'), 'hdtv'],
  [sep('dvd-?rip|dvd|dvd-?r|dvd5|dvd9'), 'dvd'],
  [sep('cam-?rip|cam|hd-?cam|ts|telesync|hd-?ts|tc|telecine|scr|screener'), 'cam'],
];

export function parseQuality(name: string): ReleaseQuality {
  const resolution = RESOLUTIONS.find(([re]) => re.test(name))?.[1] ?? null;
  // WEBRip before WEB-DL: "web" alone means WEB-DL.
  let source = SOURCES.find(([re, s]) => s !== 'web-dl' && re.test(name))?.[1] ?? null;
  if (!source && SOURCES[2]![0].test(name)) source = 'web-dl';
  if (source === 'bluray' && sep('remux').test(name)) source = 'remux';
  const codec = sep('x\\.?265|h\\.?265|hevc').test(name)
    ? 'hevc'
    : sep('av1').test(name)
      ? 'av1'
      : sep('x\\.?264|h\\.?264|avc').test(name)
        ? 'avc'
        : sep('xvid|divx').test(name)
          ? 'xvid'
          : null;
  const hdrFormats = parseHdr(name);
  const hdr = hdrFormats.includes('dv')
    ? 'dv'
    : hdrFormats.includes('hdr10+')
      ? 'hdr10+'
      : hdrFormats.length
        ? 'hdr'
        : null;
  return { resolution, source, codec, hdr, hdrFormats, audio: parseAudio(name) };
}

/** HDR formats in a release name, best first. "HDR" on its own is taken as HDR10. */
function parseHdr(name: string): ReleaseHdr[] {
  const out: ReleaseHdr[] = [];
  if (sep('dv|dovi|dolby[ .]?vision').test(name)) out.push('dv');
  if (sep('hdr10\\+|hdr10plus|hdr10p').test(name)) out.push('hdr10+');
  // "HDR10" or a bare "HDR" (but not one that is only the "HDR" of "HDR10+").
  if (sep('hdr10').test(name) || sep('hdr').test(name.replace(/hdr10(\+|plus|p)/gi, ''))) {
    out.push('hdr10');
  }
  if (sep('hlg').test(name)) out.push('hlg');
  return out;
}

function parseAudio(name: string): string | null {
  const ch = /(?:^|[^\d])([257]\.[01])(?=$|[^\d])/.exec(
    name.replace(/(dd|ddp|aac|dts|truehd|ac3|eac3|flac|opus)([257]\.[01])/gi, '$1 $2'),
  )?.[1];
  const withCh = (s: string) => (ch ? `${s} ${ch}` : s);
  if (sep('atmos').test(name)) return sep('truehd').test(name) ? 'TrueHD Atmos' : withCh('Atmos');
  if (sep('truehd').test(name)) return withCh('TrueHD');
  if (sep('dts-?hd(?:[ .-]?ma)?|dts-?x').test(name)) return withCh('DTS-HD');
  if (sep('dts').test(name)) return withCh('DTS');
  if (sep('ddp|dd\\+|e-?ac-?3|ddp[257]\\.[01]').test(name) || /ddp[257]\.[01]/i.test(name))
    return withCh('DDP');
  if (sep('dd|ac-?3|dd[257]\\.[01]').test(name) || /(?:^|[.\s])dd[257]\.[01]/i.test(name))
    return withCh('DD');
  if (sep('flac').test(name)) return withCh('FLAC');
  if (sep('opus').test(name)) return withCh('Opus');
  if (sep('aac').test(name) || /aac[257]\.[01]/i.test(name)) return withCh('AAC');
  return null;
}

export interface ReleaseScope {
  /** Every season number the name covers ("S01-S03" â†’ [1,2,3]); empty when it doesn't say. */
  seasons: number[];
  episode: number | null;
  /** "Complete" / a season range with no episode. */
  complete: boolean;
}

export function parseScope(name: string): ReleaseScope {
  const n = name.replace(/[._]/g, ' ');
  const ep = matchEpisode(n, null);
  if (ep && ep.season !== null && /s\d{1,3}\s?e\d/i.test(n.slice(ep.start, ep.end))) {
    return { seasons: [ep.season], episode: ep.episode, complete: false };
  }
  if (ep && ep.season !== null && /\d{1,2}x\d{2}/i.test(n.slice(ep.start, ep.end))) {
    return { seasons: [ep.season], episode: ep.episode, complete: false };
  }
  const range =
    /(?:^|\s)s(\d{1,3})\s?-\s?s?(\d{1,3})(?=\s|$)/i.exec(n) ??
    /seasons?\s(\d{1,3})\s?(?:-|to)\s?(\d{1,3})(?=\s|$)/i.exec(n);
  if (range) {
    const a = Number(range[1]);
    const b = Number(range[2]);
    if (b >= a && b - a < 60)
      return {
        seasons: Array.from({ length: b - a + 1 }, (_, i) => a + i),
        episode: null,
        complete: true,
      };
  }
  const one = /(?:^|\s)s(\d{1,3})(?=\s|$)/i.exec(n) ?? /(?:^|\s)season\s(\d{1,3})(?=\s|$)/i.exec(n);
  if (one) return { seasons: [Number(one[1])], episode: null, complete: false };
  return {
    seasons: [],
    episode: null,
    complete: /(?:^|\s)(complete|collection|all seasons)(?=\s|$)/i.test(n),
  };
}

/** The title part of a release name ("Show Name" from "Show.Name.S02E03.1080p…"). */
export function releaseTitle(name: string): { title: string; year: number | null } {
  const n = name.replace(/[._]/g, ' ');
  const ep =
    /(?:^|\s)(?:s\d{1,3}(?:\s?e\d{1,4})?|\d{1,2}x\d{2,3}|season\s\d{1,3}|complete)(?=\s|$|-)/i.exec(
      n,
    );
  const head = ep ? n.slice(0, ep.index) : n;
  const parsed = parseName(head.trim() || n);
  return { title: parsed.title, year: parsed.year };
}

/** Same title? Loose on punctuation, "&"/"and", a leading "The", and a trailing country / year tag. */
export function sameTitle(release: string, wanted: string[]): boolean {
  const norm = (s: string) =>
    normalizeTitleKey(s)
      .replace(/^the /, '')
      .replace(/ (us|uk|au|nz|ca)$/, '')
      .replace(/ \d{4}$/, '')
      .replace(/ /g, '');
  const r = norm(release);
  return !!r && wanted.some((w) => norm(w) === r);
}

const RES_RANK: Record<ReleaseResolution, number> = {
  '2160p': 5,
  '1080p': 4,
  '720p': 3,
  '576p': 2,
  '480p': 1,
};

/** Bigger is better: used to break ties between equally seeded releases. */
export function qualityRank(q: ReleaseQuality): number {
  const res = q.resolution ? RES_RANK[q.resolution] : 2;
  const src =
    q.source === 'remux'
      ? 5
      : q.source === 'bluray'
        ? 4
        : q.source === 'web-dl'
          ? 3
          : q.source === 'webrip'
            ? 2
            : q.source === 'cam'
              ? -10
              : 1;
  return res * 10 + src;
}
