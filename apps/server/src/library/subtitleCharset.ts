/**
 * Subtitle files that aren't UTF-8. Older .srt files are often saved in a Windows code page
 * (Windows-1252 for Western European text, 1251 for Cyrillic…). ffmpeg reads subtitles as UTF-8
 * and silently drops every line that isn't valid, so a Spanish file lost every line with an
 * accent. Such files are decoded here and handed on as UTF-8.
 */

/** Windows code pages by subtitle language (ISO 639-2, both B and T codes). */
const CODE_PAGES: [string, string[]][] = [
  ['windows-1250', ['pol', 'cze', 'ces', 'slo', 'slk', 'hun', 'rum', 'ron', 'hrv', 'scr', 'slv', 'bos', 'alb', 'sqi']],
  ['windows-1251', ['rus', 'ukr', 'bel', 'bul', 'srp', 'mac', 'mkd']],
  ['windows-1253', ['gre', 'ell']],
  ['windows-1254', ['tur', 'aze']],
  ['windows-1255', ['heb']],
  ['windows-1256', ['ara', 'per', 'fas', 'urd']],
  ['windows-1257', ['est', 'lav', 'lit']],
  ['windows-1258', ['vie']],
  ['windows-874', ['tha']],
  ['gb18030', ['chi', 'zho']],
  ['shift_jis', ['jpn']],
  ['euc-kr', ['kor']],
];
const BY_LANGUAGE = new Map(CODE_PAGES.flatMap(([page, langs]) => langs.map((l) => [l, page] as const)));

function isUtf8(buf: Buffer): boolean {
  try {
    // Streaming: the start of a file read in part may end halfway through a character.
    new TextDecoder('utf-8', { fatal: true }).decode(buf, { stream: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * The code page a subtitle file is in, or null when it can be read as it is (UTF-8, or UTF-16
 * with a byte-order mark, which ffmpeg understands). Taken from its language when known;
 * otherwise Cyrillic when most letters are high bytes, else Windows-1252.
 */
export function subtitleCharset(buf: Buffer, language: string | null | undefined): string | null {
  if (buf.length >= 2 && ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff))) return null;
  if (isUtf8(buf)) return null;
  const known = language ? BY_LANGUAGE.get(language.toLowerCase()) : undefined;
  if (known) return known;
  if (language) return 'windows-1252';
  let ascii = 0;
  let high = 0;
  for (const b of buf) {
    if ((b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a)) ascii++;
    else if (b >= 0xc0) high++;
  }
  // Western text has an accented letter here and there; Cyrillic is almost all high bytes.
  return high > ascii ? 'windows-1251' : 'windows-1252';
}

/** A subtitle file's text, decoded from its code page when it isn't UTF-8. */
export function decodeSubtitle(buf: Buffer, language: string | null | undefined): string {
  const charset = subtitleCharset(buf, language);
  return charset ? new TextDecoder(charset).decode(buf) : buf.toString('utf8');
}
