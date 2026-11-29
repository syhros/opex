/**
 * The fixture set from tools/fixtures/SPEC.md as data. Both the generator and
 * the verifier read this, so the two can never drift apart.
 */
import { type Chapter, cuesEvery, toAss, toSrt, type TextCue } from './text';

export type Lang = 'eng' | 'fre';
export type VideoCodec = 'h264' | 'hevc' | 'av1';
export type AudioCodec = 'aac' | 'truehd' | 'ac3' | 'eac3' | 'opus';
export type Layout = 'stereo' | '5.1' | '7.1';

export interface VideoSpec {
  codec: VideoCodec;
  width: number;
  height: number;
  /** HEVC Main10 HDR10 (bt2020 / smpte2084 / bt2020nc + mastering display + MaxCLL). */
  hdr10?: boolean;
}

export interface AudioSpec {
  codec: AudioCodec;
  layout: Layout;
  lang: Lang;
  title?: string;
  default?: boolean;
}

export type SubCodec = 'subrip' | 'ass' | 'hdmv_pgs_subtitle';

export interface SubSpec {
  codec: SubCodec;
  lang: Lang;
  title?: string;
  forced?: boolean;
  cues: TextCue[];
}

export interface MediaFixture {
  kind: 'media';
  /** Path relative to the media root, '/'-separated. */
  rel: string;
  container: 'mp4' | 'mkv';
  duration: number;
  video: VideoSpec;
  audio: AudioSpec[];
  subs: SubSpec[];
  chapters: Chapter[];
  /** Rough relative encode cost, used to start the slow jobs first. */
  cost: number;
}

export interface SidecarFixture {
  kind: 'sidecar';
  rel: string;
  codec: 'subrip' | 'ass';
  cues: TextCue[];
  render(): string;
}

export type Fixture = MediaFixture | SidecarFixture;

export const CHANNELS: Record<Layout, number> = { stereo: 2, '5.1': 6, '7.1': 8 };

const lines = (d: number) => cuesEvery(d, (n) => `Line ${n}`);

function srtSidecar(rel: string, cues: TextCue[]): SidecarFixture {
  return { kind: 'sidecar', rel, codec: 'subrip', cues, render: () => toSrt(cues) };
}

function assSidecar(rel: string, cues: TextCue[], title: string): SidecarFixture {
  return { kind: 'sidecar', rel, codec: 'ass', cues, render: () => toAss(cues, title) };
}

function smallMovie(folder: string, file = folder, duration = 12): MediaFixture {
  return {
    kind: 'media',
    rel: `Movies/${folder}/${file}.mp4`,
    container: 'mp4',
    duration,
    video: { codec: 'h264', width: 640, height: 360 },
    audio: [{ codec: 'aac', layout: 'stereo', lang: 'eng', default: true }],
    subs: [],
    chapters: [],
    cost: 1,
  };
}

function signalLost(season: string, file: string): MediaFixture {
  return {
    kind: 'media',
    rel: `TV/Signal Lost (2019)/${season}/${file}.mkv`,
    container: 'mkv',
    duration: 40,
    video: { codec: 'h264', width: 1280, height: 720 },
    audio: [{ codec: 'ac3', layout: '5.1', lang: 'eng', default: true }],
    subs: [],
    chapters: [
      { start: 0, title: 'Episode' },
      { start: 34, title: 'Credits' },
    ],
    cost: 3,
  };
}

function harbourLights(ep: number): MediaFixture {
  return {
    kind: 'media',
    rel: `TV/Harbour Lights/Season 1/Harbour Lights S01E0${ep}.mp4`,
    container: 'mp4',
    duration: 30,
    video: { codec: 'h264', width: 640, height: 360 },
    audio: [{ codec: 'aac', layout: 'stereo', lang: 'eng', default: true }],
    subs: [],
    chapters: [],
    cost: 1,
  };
}

const BBT = 'Movies/Big Buck Test (2008)/Big Buck Test (2008)';

export const FIXTURES: Fixture[] = [
  // 1. H.264 High 1080p MP4 + sidecars
  {
    kind: 'media',
    rel: `${BBT}.mp4`,
    container: 'mp4',
    duration: 60,
    video: { codec: 'h264', width: 1920, height: 1080 },
    audio: [{ codec: 'aac', layout: 'stereo', lang: 'eng', default: true }],
    subs: [],
    chapters: [
      { start: 0, title: 'Opening' },
      { start: 20, title: 'Middle' },
      { start: 52, title: 'Credits' },
    ],
    cost: 8,
  },
  srtSidecar(`${BBT}.en.srt`, lines(60)),
  srtSidecar(
    `${BBT}.en.sdh.srt`,
    cuesEvery(60, (n) => (n % 2 ? `[BEEPING] Line ${n}` : `Line ${n}`)),
  ),
  assSidecar(
    `${BBT}.fr.ass`,
    cuesEvery(60, (n) => `Ligne ${n}`),
    'Big Buck Test (fr)',
  ),

  // 2. HEVC Main10 HDR10 4K, TrueHD 7.1 + AAC + AC-3, SRT/ASS/PGS/forced SRT
  {
    kind: 'media',
    rel: 'Movies/Chroma Peak (2021) {tmdb-900002}/Chroma Peak (2021).mkv',
    container: 'mkv',
    duration: 60,
    video: { codec: 'hevc', width: 3840, height: 2160, hdr10: true },
    audio: [
      { codec: 'truehd', layout: '7.1', lang: 'eng', title: 'TrueHD 7.1', default: true },
      { codec: 'aac', layout: 'stereo', lang: 'eng', title: 'Stereo' },
      { codec: 'ac3', layout: '5.1', lang: 'fre', title: 'Français' },
    ],
    subs: [
      { codec: 'subrip', lang: 'eng', title: 'English', cues: lines(60) },
      {
        codec: 'ass',
        lang: 'eng',
        title: 'English (Styled)',
        cues: cuesEvery(60, (n) => `Styled line ${n}`),
      },
      {
        codec: 'hdmv_pgs_subtitle',
        lang: 'eng',
        title: 'English (PGS)',
        cues: cuesEvery(60, (n) => `PGS ${n}`),
      },
      {
        codec: 'subrip',
        lang: 'eng',
        title: 'English (Forced)',
        forced: true,
        cues: cuesEvery(60, (n) => `Forced ${n}`, { interval: 20, offset: 2 }),
      },
    ],
    chapters: [
      { start: 0, title: 'Opening' },
      { start: 25, title: 'Act II' },
      { start: 50, title: 'Credits' },
    ],
    cost: 40,
  },

  // 3. AV1 + Opus 5.1
  {
    kind: 'media',
    rel: 'Movies/Orbit (2022)/Orbit (2022).mkv',
    container: 'mkv',
    duration: 60,
    video: { codec: 'av1', width: 1920, height: 1080 },
    audio: [{ codec: 'opus', layout: '5.1', lang: 'eng', default: true }],
    subs: [],
    chapters: [],
    cost: 10,
  },
  srtSidecar(
    'Movies/Orbit (2022)/Orbit (2022).en.forced.srt',
    cuesEvery(60, (n) => `Forced ${n}`, { interval: 20, offset: 2 }),
  ),

  // 4. Scene-named release: H.264 720p, E-AC-3 5.1, embedded SRT
  {
    kind: 'media',
    rel: 'Movies/Night Market (2019)/Night.Market.2019.1080p.WEB-DL.DDP5.1.H.264-GRP.mkv',
    container: 'mkv',
    duration: 60,
    video: { codec: 'h264', width: 1280, height: 720 },
    audio: [{ codec: 'eac3', layout: '5.1', lang: 'eng', default: true }],
    subs: [{ codec: 'subrip', lang: 'eng', cues: lines(60) }],
    chapters: [],
    cost: 4,
  },

  // 5. Small library filler
  smallMovie('Paper Lanterns (2015)'),
  smallMovie('The Long Field (2018)'),
  smallMovie('Saltwater (2020)'),
  smallMovie('Glass Harbor (2017)'),
  smallMovie('Quiet Engines (2023)'),
  smallMovie('Ember & Ash (2024)'),
  smallMovie('Tidewater (2012) [imdbid-tt0900010]', 'Tidewater (2012)'),

  // 6. Intentionally unmatched
  smallMovie('Untitled Home Video', 'clip01', 8),

  // 7. TV with specials and a multi-episode file
  signalLost('Season 01', 'Signal Lost - S01E01 - Pilot'),
  signalLost('Season 01', 'Signal Lost - S01E02 - The Tower'),
  signalLost('Season 01', 'Signal Lost - S01E03-E04 - Two Nights'),
  signalLost('Season 02', 'Signal Lost - S02E01 - Return'),
  signalLost('Season 02', 'Signal Lost - S02E02 - Static'),
  signalLost('Season 00', 'Signal Lost - S00E01 - Behind the Scenes'),
  srtSidecar('TV/Signal Lost (2019)/Season 01/Signal Lost - S01E01 - Pilot.en.srt', lines(40)),

  // 8. TV without a year in the folder name
  harbourLights(1),
  harbourLights(2),
  harbourLights(3),
];
