/** Media-level primitives shared by the scanner, decision engine and UI. */

export type HdrFormat = 'sdr' | 'hdr10' | 'hdr10plus' | 'hlg' | 'dv';
export type StreamType = 'video' | 'audio' | 'subtitle';

export interface ProbedStream {
  id: number;
  /** ffprobe stream index (embedded) or -1 for external sidecars. */
  index: number;
  type: StreamType;
  codec: string;
  codecTag?: string | null;
  profile?: string | null;
  level?: number | null;
  bitDepth?: number | null;
  width?: number | null;
  height?: number | null;
  fps?: number | null;
  /** The video is interlaced (ffprobe field_order tt/bb/tb/bt). */
  interlaced?: boolean | null;
  hdr?: HdrFormat | null;
  dvProfile?: number | null;
  dvBlCompat?: number | null;
  channels?: number | null;
  channelLayout?: string | null;
  language?: string | null;
  title?: string | null;
  isDefault: boolean;
  isForced: boolean;
  isSdh: boolean;
  external: boolean;
  bitrate?: number | null;
}

export interface Chapter {
  start: number;
  end: number;
  title: string | null;
}

export interface ProbedFile {
  id: number;
  /** ffprobe format_name, e.g. "matroska,webm" or "mov,mp4,m4a,3gp,3g2,mj2" */
  container: string;
  durationS: number;
  bitrate: number | null;
  streams: ProbedStream[];
  hasKeyframeIndex: boolean;
  path?: string;
}

export const IMAGE_SUBTITLE_CODECS = new Set([
  'hdmv_pgs_subtitle',
  'pgssub',
  'dvd_subtitle',
  'dvdsub',
  'dvb_subtitle',
  'xsub',
]);
export const TEXT_SUBTITLE_CODECS = new Set(['subrip', 'srt', 'ass', 'ssa', 'mov_text', 'webvtt', 'text']);

export function isImageSubtitle(codec: string): boolean {
  return IMAGE_SUBTITLE_CODECS.has(codec.toLowerCase());
}
export function isTextSubtitle(codec: string): boolean {
  return TEXT_SUBTITLE_CODECS.has(codec.toLowerCase());
}

/** ASS/SSA scripts (styled rendering via JASSUB). */
export function isAssCodec(codec: string): boolean {
  const c = codec.toLowerCase();
  return c === 'ass' || c === 'ssa';
}

export type NormalizedContainer = 'mp4' | 'mov' | 'webm' | 'mkv' | 'ts' | 'avi' | 'other';

export function normalizeContainer(formatName: string, streams: ProbedStream[] = []): NormalizedContainer {
  const f = formatName.toLowerCase();
  if (f.includes('mp4') || f.includes('mov')) return f.startsWith('mov') && !f.includes('mp4') ? 'mov' : 'mp4';
  if (f.includes('matroska') || f.includes('webm')) {
    const webmOk = streams
      .filter((s) => !s.external)
      .every((s) =>
        s.type === 'video'
          ? ['vp8', 'vp9', 'av1'].includes(s.codec)
          : s.type === 'audio'
            ? ['opus', 'vorbis'].includes(s.codec)
            : s.codec === 'webvtt',
      );
    return webmOk && streams.length > 0 ? 'webm' : 'mkv';
  }
  if (f.includes('mpegts')) return 'ts';
  if (f.includes('avi')) return 'avi';
  return 'other';
}

/** Normalise ffprobe audio codec names to profile vocabulary. */
export function normalizeAudioCodec(codec: string, profile?: string | null): string {
  const c = codec.toLowerCase();
  if (c.startsWith('pcm_')) return 'pcm';
  if (c === 'dts' && profile && /hd|ma|x/i.test(profile)) return 'dts';
  if (c === 'mp2' || c === 'mp3') return c;
  return c;
}

export function friendlyCodec(codec: string, profile?: string | null): string {
  const c = codec.toLowerCase();
  const map: Record<string, string> = {
    h264: 'H.264',
    hevc: 'HEVC',
    av1: 'AV1',
    vp9: 'VP9',
    vp8: 'VP8',
    mpeg2video: 'MPEG-2',
    mpeg4: 'MPEG-4',
    vc1: 'VC-1',
    aac: 'AAC',
    ac3: 'Dolby Digital (AC-3)',
    eac3: 'Dolby Digital Plus (E-AC-3)',
    truehd: 'Dolby TrueHD',
    dts: profile && /ma/i.test(profile) ? 'DTS-HD MA' : 'DTS',
    flac: 'FLAC',
    opus: 'Opus',
    mp3: 'MP3',
    vorbis: 'Vorbis',
    alac: 'ALAC',
    pcm: 'PCM',
    subrip: 'SRT',
    ass: 'ASS',
    ssa: 'SSA',
    mov_text: 'MP4 text',
    webvtt: 'WebVTT',
    hdmv_pgs_subtitle: 'PGS',
    dvd_subtitle: 'VobSub',
    dvb_subtitle: 'DVB',
  };
  if (c.startsWith('pcm_')) return 'PCM';
  return map[c] ?? codec.toUpperCase();
}

export function channelLabel(channels: number | null | undefined): string {
  if (!channels) return '';
  if (channels === 1) return 'Mono';
  if (channels === 2) return 'Stereo';
  if (channels === 6) return '5.1';
  if (channels === 8) return '7.1';
  return `${channels}ch`;
}

export function resolutionLabel(width?: number | null, height?: number | null): string {
  const w = width ?? 0;
  const h = height ?? 0;
  if (w >= 3200 || h >= 1800) return '4K';
  if (w >= 1800 || h >= 1000) return '1080p';
  if (w >= 1200 || h >= 700) return '720p';
  if (h >= 560) return '576p';
  if (h >= 470) return '480p';
  return 'SD';
}

export function hdrLabel(hdr?: HdrFormat | null): string | null {
  switch (hdr) {
    case 'hdr10':
      return 'HDR10';
    case 'hdr10plus':
      return 'HDR10+';
    case 'hlg':
      return 'HLG';
    case 'dv':
      return 'Dolby Vision';
    default:
      return null;
  }
}

const LANG_NAMES: Record<string, string> = {
  eng: 'English',
  fre: 'French',
  fra: 'French',
  ger: 'German',
  deu: 'German',
  spa: 'Spanish',
  ita: 'Italian',
  jpn: 'Japanese',
  kor: 'Korean',
  chi: 'Chinese',
  zho: 'Chinese',
  por: 'Portuguese',
  rus: 'Russian',
  dut: 'Dutch',
  nld: 'Dutch',
  swe: 'Swedish',
  nor: 'Norwegian',
  dan: 'Danish',
  fin: 'Finnish',
  pol: 'Polish',
  hin: 'Hindi',
  ara: 'Arabic',
  tur: 'Turkish',
  cze: 'Czech',
  heb: 'Hebrew',
  vie: 'Vietnamese',
  hun: 'Hungarian',
  gre: 'Greek',
  tha: 'Thai',
  ind: 'Indonesian',
  may: 'Malay',
  ukr: 'Ukrainian',
  rum: 'Romanian',
  bul: 'Bulgarian',
  hrv: 'Croatian',
  srp: 'Serbian',
  slo: 'Slovak',
  slv: 'Slovenian',
  est: 'Estonian',
  lav: 'Latvian',
  lit: 'Lithuanian',
  ice: 'Icelandic',
  cat: 'Catalan',
  baq: 'Basque',
  glg: 'Galician',
  per: 'Persian',
  fil: 'Filipino',
  tam: 'Tamil',
  tel: 'Telugu',
  ben: 'Bengali',
  urd: 'Urdu',
  und: 'Unknown',
};

const ISO1_TO_2: Record<string, string> = {
  en: 'eng',
  fr: 'fre',
  de: 'ger',
  es: 'spa',
  it: 'ita',
  ja: 'jpn',
  ko: 'kor',
  zh: 'chi',
  pt: 'por',
  ru: 'rus',
  nl: 'dut',
  sv: 'swe',
  no: 'nor',
  nb: 'nor',
  da: 'dan',
  fi: 'fin',
  pl: 'pol',
  hi: 'hin',
  ar: 'ara',
  tr: 'tur',
  cs: 'cze',
  he: 'heb',
  vi: 'vie',
  hu: 'hun',
  el: 'gre',
  th: 'tha',
  id: 'ind',
  ms: 'may',
  uk: 'ukr',
  ro: 'rum',
  bg: 'bul',
  hr: 'hrv',
  sr: 'srp',
  sk: 'slo',
  sl: 'slv',
  et: 'est',
  lv: 'lav',
  lt: 'lit',
  is: 'ice',
  ca: 'cat',
  eu: 'baq',
  gl: 'glg',
  fa: 'per',
  tl: 'fil',
  ta: 'tam',
  te: 'tel',
  bn: 'ben',
  ur: 'urd',
};
const SYNONYMS: Record<string, string> = {
  fra: 'fre',
  deu: 'ger',
  zho: 'chi',
  nld: 'dut',
  ces: 'cze',
  ell: 'gre',
  msa: 'may',
  ron: 'rum',
  slk: 'slo',
  isl: 'ice',
  eus: 'baq',
  fas: 'per',
  tgl: 'fil',
  nob: 'nor',
  nno: 'nor',
};

/** Normalise any language tag (en, eng, en-GB, fra) to an ISO 639-2/B code. */
export function normalizeLang(lang: string | null | undefined): string {
  if (!lang) return 'und';
  const l = lang.toLowerCase().split(/[-_]/)[0] ?? 'und';
  if (l.length === 2) return ISO1_TO_2[l] ?? l;
  return SYNONYMS[l] ?? l;
}

export function languageName(lang: string | null | undefined): string {
  const code = normalizeLang(lang);
  return LANG_NAMES[code] ?? (code === 'und' ? 'Unknown' : code.toUpperCase());
}

/** Two-letter BCP-47 tag for HLS LANGUAGE attributes / <track srclang>. */
export function toBcp47(lang: string | null | undefined): string {
  const code = normalizeLang(lang);
  const entry = Object.entries(ISO1_TO_2).find(([, v]) => v === code);
  return entry ? entry[0] : code === 'und' ? 'und' : code;
}
