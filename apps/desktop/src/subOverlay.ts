/**
 * Plain-text subtitles (SRT, WebVTT…) drawn by opex as an mpv OSD overlay instead of by mpv's
 * own subtitle renderer, when the style has a background box.
 *
 * Why: libass pads its background box by the outline (and shadow) size, the same on every
 * side. opex wants room either side of a line but a tight box above and below, and libass
 * only takes separate horizontal and vertical sizes as inline tags (\xbord, \ybord), which
 * can't be added to mpv's own subtitle events. So the text comes from mpv (`sub-text/ass`,
 * which follows sub-delay and seeks) and goes back as one ASS event with those tags, placed
 * where mpv would put the subtitle. ASS and picture subtitles keep mpv's renderer.
 *
 * Sizes follow mpv's text subtitles: pixels at 720p, scaled with the window's height.
 */
import type { NativeSubtitleStyle } from '@opex/shared';

/** mpv's `osd-dimensions`: the window in pixels, and the black bars round the video. */
export interface OsdDims {
  w: number;
  h: number;
  mt: number;
  mb: number;
  ml: number;
  mr: number;
}

/** Codecs mpv converts from plain text (they have no styling of their own to keep). */
const TEXT_CODECS = new Set(['subrip', 'srt', 'webvtt', 'mov_text', 'text', 'microdvd', 'subviewer', 'sami', 'realtext', 'mpl2', 'vplayer', 'pjs', 'jacosub', 'stl', 'eia_608']);

/** mpv's defaults (sub-font-size, sub-margin-y), in pixels at 720p. */
const FONT_SIZE = 38;
const MARGIN_Y = 34;
/** The box's padding at 720p: room either side, close above and below. */
export const BOX_PAD_X = 10;
export const BOX_PAD_Y = 0.5;

const FONTS: Record<NonNullable<NativeSubtitleStyle['font']>, string> = {
  sans: 'opex Inter',
  serif: 'Georgia',
  mono: 'Consolas',
  rounded: 'Arial Rounded MT Bold',
};
const COLOURS: Record<NonNullable<NativeSubtitleStyle['color']>, string> = {
  white: 'FFFFFF',
  yellow: 'FFE14D',
  cyan: '5CE1FF',
  green: '7DFF8A',
};

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const r1 = (v: number) => Math.round(v * 10) / 10;
const hex2 = (v: number) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0').toUpperCase();
/** RRGGBB to ASS's &HBBGGRR&. */
const assColour = (rgb: string) => `&H${rgb.slice(4, 6)}${rgb.slice(2, 4)}${rgb.slice(0, 2)}&`;

/** The style's background opacity (the same default as subtitleStyleProps). */
export function boxOpacity(style: NativeSubtitleStyle): number {
  return clamp(style.background ?? 0.5, 0, 1);
}

/** Whether opex draws this track's subtitles itself: a plain-text track and a boxed style. */
export function usesOverlay(style: NativeSubtitleStyle | null, codec: string | null | undefined): boolean {
  if (!style || !codec) return false;
  if (typeof style.background !== 'number' && !style.edge) return false;
  return boxOpacity(style) >= 0.02 && TEXT_CODECS.has(codec.toLowerCase());
}

/**
 * The ASS event for `text` (mpv's sub-text/ass) in a window of `d`, or '' when there's nothing
 * to show. The leading tags win over any in the text (libass keeps the first \an and \pos), but
 * a subtitle that asks for the top of the picture ({\an8}) still goes there.
 */
export function overlayEvent(text: string, style: NativeSubtitleStyle, d: OsdDims): string {
  const body = text.replace(/\r?\n/g, '\\N').trim();
  if (!body || body.replace(/\{[^}]*\}|\\N|\\h/g, '').trim() === '' || d.w < 1 || d.h < 1) return '';
  const k = d.h / 720;
  const top = d.mt;
  const bottom = d.h - d.mb;
  const height = Math.max(1, bottom - top);
  const x = d.ml + (d.w - d.ml - d.mr) / 2;
  const margin = MARGIN_Y * k;
  let an: number;
  let y: number;
  if (style.position === 'top' || /\\an[789]/.test(body)) {
    an = 8;
    y = top + Math.max(margin, height * 0.03);
  } else {
    an = 2;
    const lift = clamp(style.lift ?? (style.position === 'raised' ? 12 : 0), 0, 60);
    y = bottom - margin - (height - margin) * (lift / 100);
  }
  const size = FONT_SIZE * clamp(style.scale, 0.3, 4) * k;
  const font = FONTS[style.font ?? 'sans'] ?? FONTS.sans;
  const colour = COLOURS[style.color ?? 'white'] ?? COLOURS.white;
  const tags = [
    `\\an${an}`,
    `\\pos(${r1(x)},${r1(y)})`,
    '\\q0',
    `\\fn${font}`,
    `\\fs${r1(size)}`,
    `\\b${style.bold ? 1 : 0}`,
    `\\1c${assColour(colour)}`,
    '\\1a&H00&',
    // The outline only pads the box: fully transparent.
    '\\3a&HFF&',
    '\\4c&H000000&',
    `\\4a&H${hex2(255 - boxOpacity(style) * 255)}&`,
    '\\bord0',
    `\\xbord${r1(BOX_PAD_X * k)}`,
    `\\ybord${r1(BOX_PAD_Y * k)}`,
    '\\shad0',
    '\\blur0',
  ].join('');
  return `{${tags}}${body}`;
}
