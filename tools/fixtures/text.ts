/** Text subtitle (SRT / ASS) and ffmetadata chapter writers for the fixture set. */

export interface TextCue {
  start: number;
  end: number;
  text: string;
}

/** Cues every `interval` s, each shown for `show` s from `offset`, labelled by `label(n)`. */
export function cuesEvery(
  durationSec: number,
  label: (n: number) => string,
  {
    interval = 5,
    show = 4,
    offset = 0.5,
  }: { interval?: number; show?: number; offset?: number } = {},
): TextCue[] {
  const cues: TextCue[] = [];
  for (let i = 0; offset + i * interval + show <= durationSec; i++) {
    const start = offset + i * interval;
    cues.push({ start, end: start + show, text: label(i + 1) });
  }
  return cues;
}

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}

function srtTime(sec: number): string {
  const ms = Math.round(sec * 1000);
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor(ms / 60_000) % 60;
  const s = Math.floor(ms / 1000) % 60;
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms % 1000, 3)}`;
}

function assTime(sec: number): string {
  const cs = Math.round(sec * 100);
  const h = Math.floor(cs / 360_000);
  const m = Math.floor(cs / 6000) % 60;
  const s = Math.floor(cs / 100) % 60;
  return `${h}:${pad(m)}:${pad(s)}.${pad(cs % 100)}`;
}

export function toSrt(cues: readonly TextCue[]): string {
  return cues
    .map((c, i) => `${i + 1}\r\n${srtTime(c.start)} --> ${srtTime(c.end)}\r\n${c.text}\r\n`)
    .join('\r\n');
}

export function toAss(cues: readonly TextCue[], title: string): string {
  const head = [
    '[Script Info]',
    `Title: ${title}`,
    'ScriptType: v4.00+',
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    'PlayResX: 1920',
    'PlayResY: 1080',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Default,Arial,64,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,3,1,2,60,60,60,1',
    'Style: Sign,Arial,56,&H0000E5FF,&H000000FF,&H00202020,&H80000000,-1,0,0,0,100,100,0,0,1,2,0,8,60,60,60,1',
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  const events = cues.map((c, i) => {
    // Alternate plain and styled events so renderers have something to style.
    const style = i % 2 === 0 ? 'Default' : 'Sign';
    const text = i % 2 === 0 ? c.text : `{\\i1}${c.text}{\\i0}`;
    return `Dialogue: 0,${assTime(c.start)},${assTime(c.end)},${style},,0,0,0,,${text}`;
  });
  return [...head, ...events, ''].join('\r\n');
}

export interface Chapter {
  start: number;
  title: string;
}

function escapeMeta(s: string): string {
  return s.replace(/[=;#\\\n]/g, (c) => `\\${c}`);
}

/** ffmetadata file with chapters; each chapter ends where the next starts. */
export function toFfmetadata(chapters: readonly Chapter[], durationSec: number): string {
  const lines = [';FFMETADATA1'];
  chapters.forEach((c, i) => {
    const end = chapters[i + 1]?.start ?? durationSec;
    lines.push(
      '[CHAPTER]',
      'TIMEBASE=1/1000',
      `START=${Math.round(c.start * 1000)}`,
      `END=${Math.round(end * 1000)}`,
      `title=${escapeMeta(c.title)}`,
    );
  });
  return `${lines.join('\n')}\n`;
}
