import type { SubtitleSyncStatus, UserPrefs } from '@opex/shared';

type SubtitleStyle = UserPrefs['subtitleStyle'];

/** Subtitle size multipliers (relative to ~4.5% of the video height). */
export const CUE_SIZES: Record<SubtitleStyle['size'], string> = {
  small: '0.85em',
  medium: '1em',
  large: '1.25em',
  xlarge: '1.55em',
};

export const CUE_FONTS: Record<SubtitleStyle['font'], { label: string; family: string }> = {
  sans: { label: 'Sans', family: 'var(--font-sans), system-ui, sans-serif' },
  serif: { label: 'Serif', family: 'Georgia, "Times New Roman", serif' },
  mono: { label: 'Mono', family: 'ui-monospace, "SF Mono", Consolas, monospace' },
  rounded: { label: 'Rounded', family: 'ui-rounded, "SF Pro Rounded", "Nunito", "Arial Rounded MT Bold", sans-serif' },
};

export const CUE_COLORS: Record<SubtitleStyle['color'], string> = {
  white: '#ffffff',
  yellow: '#ffe14d',
  cyan: '#5ce1ff',
  green: '#7dff8a',
};

/** text-shadow for an edge style (auto: a soft shadow when the background is faint). */
export function cueShadow(edge: SubtitleStyle['edge'], background: number): string {
  switch (edge) {
    case 'none':
      return 'none';
    case 'shadow':
      return '0 2px 4px rgba(0,0,0,.95)';
    case 'outline':
      return '-1px -1px 0 #000,1px -1px 0 #000,-1px 1px 0 #000,1px 1px 0 #000,0 0 2px #000';
    case 'raised':
      return '1px 1px 0 #444,2px 2px 0 #000';
    default:
      return background < 0.3 ? '0 1px 3px rgba(0,0,0,.9)' : 'none';
  }
}

/** Inline style for previews (settings, the player's style panel). */
export function cuePreviewStyle(style: SubtitleStyle): React.CSSProperties {
  return {
    fontFamily: CUE_FONTS[style.font].family,
    color: CUE_COLORS[style.color],
    fontWeight: style.bold ? 700 : 500,
    background: `rgba(0,0,0,${style.background})`,
    textShadow: cueShadow(style.edge, style.background),
  };
}

/**
 * Cue CSS for the player's <video>. The background is painted once, per line, by ::cue,
 * close above and below the text. ::cue can't take padding, so the room either side of a
 * line comes from the cue text itself (padCueText).
 * WebKit (Safari, iOS) also draws its own box behind each cue (the display/backdrop
 * elements, styled from the system caption settings), which stacked a second background
 * under ours and left one showing even with "no background". Those are cleared here.
 * Each WebKit pseudo-element gets its own rule: one unknown selector would void a shared rule.
 */
export function cueCss(selector: string, fontPx: number, style: Pick<SubtitleStyle, 'background'> & Partial<SubtitleStyle>): string {
  const bg = Math.min(1, Math.max(0, style.background));
  const font = CUE_FONTS[style.font ?? 'sans'].family;
  const color = CUE_COLORS[style.color ?? 'white'];
  const weight = style.bold ? 700 : 500;
  return [
    `${selector}::cue{font-family:${font};font-size:${Math.round(fontPx)}px;font-weight:${weight};color:${color};background-color:rgba(0,0,0,${bg});text-shadow:${cueShadow(style.edge ?? 'auto', bg)};line-height:1.25}`,
    `${selector}::-webkit-media-text-track-display{background-color:transparent!important}`,
    `${selector}::-webkit-media-text-track-display-backdrop{background-color:transparent!important}`,
  ].join('\n');
}

/** Two no-break spaces: about half a letter's width of background either side of a line. */
export const CUE_PAD = '\u00a0\u00a0';

/**
 * A cue's text with CUE_PAD at both ends of every line, so each line's background reaches a
 * little past its words left and right (no-break spaces aren't trimmed like ordinary ones).
 * Running it again changes nothing.
 */
export function padCueText(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      if (!line.trim()) return line;
      let out = line;
      if (!out.startsWith(CUE_PAD)) out = CUE_PAD + out;
      if (!out.endsWith(CUE_PAD)) out = out + CUE_PAD;
      return out;
    })
    .join('\n');
}

/**
 * "Subtitles timed for": the frame rates a subtitle can be made for that drift against this
 * video (film and PAL rates together, NTSC rates together). Empty when the video's rate is
 * unknown or unusual. 29.97 vs 25 doesn't drift: time-based cues don't count frames.
 */
export function subtitleFpsChoices(videoFps: number | null | undefined): { fps: number; label: string }[] {
  if (!videoFps) return [];
  const near = (a: number, b: number) => Math.abs(a - b) < 0.02;
  const film = [{ fps: 24000 / 1001, label: '23.976 fps' }, { fps: 24, label: '24 fps' }, { fps: 25, label: '25 fps' }];
  const ntsc = [{ fps: 30000 / 1001, label: '29.97 fps' }, { fps: 30, label: '30 fps' }];
  const list = film.some((f) => near(f.fps, videoFps)) ? film : ntsc.some((f) => near(f.fps, videoFps)) ? ntsc : [];
  return list.filter((f) => !near(f.fps, videoFps));
}

/** Which of those a speed stands for (null: as the video, or none of them). */
export function fpsForSpeed(speed: number, videoFps: number | null | undefined): number | null {
  if (!videoFps || Math.abs(speed - 1) < 0.0005) return null;
  return subtitleFpsChoices(videoFps).find((c) => Math.abs(c.fps / videoFps - speed) < 0.0005)?.fps ?? null;
}

/** Subtitle delay remembered per title (seconds; positive = later). */
export function readSubtitleOffset(itemId: number): number {
  try {
    const v = Number(localStorage.getItem(`opex:sub-offset:${itemId}`));
    return Number.isFinite(v) ? v : 0;
  } catch {
    return 0;
  }
}

export function storeSubtitleOffset(itemId: number, offset: number): void {
  try {
    if (offset === 0) localStorage.removeItem(`opex:sub-offset:${itemId}`);
    else localStorage.setItem(`opex:sub-offset:${itemId}`, String(offset));
  } catch {
    /* ignore */
  }
}

/** Speed for this title's subtitles from auto sync (1: as timed); see SubtitleSyncResult. */
export function readSubtitleSpeed(itemId: number): number {
  try {
    const v = Number(localStorage.getItem(`opex:sub-speed:${itemId}`));
    return Number.isFinite(v) && v >= 0.5 && v <= 2 ? v : 1;
  } catch {
    return 1;
  }
}

export function storeSubtitleSpeed(itemId: number, speed: number): void {
  try {
    if (speed === 1) localStorage.removeItem(`opex:sub-speed:${itemId}`);
    else localStorage.setItem(`opex:sub-speed:${itemId}`, String(speed));
  } catch {
    /* ignore */
  }
}

/** Move cues to `original × speed + offset` (originals kept in `originals`). */
export function shiftCues(
  cues: Iterable<{ startTime: number; endTime: number }>,
  offset: number,
  originals: WeakMap<object, { start: number; end: number }>,
  speed = 1,
): void {
  for (const cue of cues) {
    let o = originals.get(cue);
    if (!o) {
      o = { start: cue.startTime, end: cue.endTime };
      originals.set(cue, o);
    }
    const start = Math.max(0, o.start * speed + offset);
    const end = Math.max(start, o.end * speed + offset);
    if (cue.startTime !== start) cue.startTime = start;
    if (cue.endTime !== end) cue.endTime = end;
  }
}

/** Effective size multiplier: the fine `scale` once set, else the S/M/L/XL step. */
export function cueScale(style: Pick<SubtitleStyle, 'size'> & { scale?: number }): number {
  return style.scale ?? parseFloat(CUE_SIZES[style.size]);
}

/** Effective lift (% of the picture above the bottom edge) for bottom subtitles. */
export function cueLift(style: Pick<SubtitleStyle, 'position'> & { lift?: number }): number {
  if (style.position === 'top') return 0;
  return style.lift ?? (style.position === 'raised' ? 12 : 0);
}

/**
 * VTT cue placement for a style: top line, a lifted bottom (percent line), or the default.
 * `view`: the part of the video element on screen, in % of its height (zoomed "crop bars"
 * picture mode), so cues stay inside it instead of in the cropped-off bars.
 */
export function cuePlacement(
  style: Pick<SubtitleStyle, 'position'> & { lift?: number },
  view: { top: number; bottom: number } = { top: 0, bottom: 100 },
): { line: number | 'auto'; snapToLines: boolean; lineAlign: 'start' | 'center' | 'end' } {
  const zoomed = view.top > 0 || view.bottom < 100;
  const span = (view.bottom - view.top) / 100;
  if (style.position === 'top') return zoomed ? { line: round2(view.top + 2 * span), snapToLines: false, lineAlign: 'start' } : { line: 0, snapToLines: true, lineAlign: 'start' };
  const lift = cueLift(style);
  if (lift <= 0 && !zoomed) return { line: 'auto', snapToLines: true, lineAlign: 'start' };
  return { line: round2(Math.max(0, view.bottom - (5 + lift) * span)), snapToLines: false, lineAlign: 'end' };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Chromium and WebKit draw cues in a ::-webkit-media-text-track-container that CSS can move,
 * so the player slides the captions up over its control bar instead of re-placing every cue
 * (which meant switching the track off and on each time the controls came or went). Firefox
 * has no such element and keeps re-placing cues.
 */
export function canShiftCaptions(): boolean {
  return typeof document !== 'undefined' && !('MozAppearance' in document.documentElement.style);
}

/** CSS that lifts a video's caption layer by `px` (0: back in place), animated. */
export function captionShiftCss(selector: string, px: number): string {
  return `${selector}::-webkit-media-text-track-container{transform:translateY(${-Math.max(0, Math.round(px))}px);transition:transform 200ms ease}`;
}

/** What "Sync all subtitles" did, in a sentence or two. */
export function syncSummary(s: SubtitleSyncStatus): string {
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  if (!s.checked) {
    if (s.kept) return `Nothing changed: ${s.kept === 1 ? 'the only subtitle has' : `all ${s.kept} subtitles have`} timing you set by hand.`;
    return 'No subtitle could be checked: an episode needs a text subtitle (SRT, VTT or ASS) and to be at least 2 minutes long.';
  }
  const parts = [`Lined up ${s.synced} of ${n(s.checked, 'subtitle', 'subtitles')}.`];
  if (s.unsure) parts.push(`${n(s.unsure, 'was', 'were')} left as ${s.unsure === 1 ? 'it was' : 'they were'}: no clear match with the speech.`);
  if (s.kept) parts.push(`${n(s.kept, 'kept its', 'kept their')} hand-set timing.`);
  return parts.join(' ');
}
