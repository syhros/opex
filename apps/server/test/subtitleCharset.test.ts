import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeSubtitle, subtitleCharset } from '../src/library/subtitleCharset';
import { guessSidecarLanguage } from '../src/library/subtitleLanguage';

const cp1252 = (s: string) => Buffer.from([...s].map((c) => c.charCodeAt(0)));
// "Привет, как дела?" in Windows-1251.
const cyr = Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2, 0x2c, 0x20, 0xea, 0xe0, 0xea, 0x20, 0xe4, 0xe5, 0xeb, 0xe0, 0x3f]);

describe('subtitle code pages', () => {
  it('leaves UTF-8 and UTF-16 with a byte-order mark alone', () => {
    expect(subtitleCharset(Buffer.from('¿Por qué?', 'utf8'), 'spa')).toBeNull();
    expect(subtitleCharset(Buffer.from([0xff, 0xfe, 0x41, 0x00]), null)).toBeNull();
    // A part read that ends halfway through a character is still UTF-8.
    expect(subtitleCharset(Buffer.from('qué', 'utf8').subarray(0, 3), null)).toBeNull();
  });

  it('reads Western text as Windows-1252 (real: National Treasure, Spanish in a .en.srt)', () => {
    const buf = cp1252('1\r\n00:00:01,563 --> 00:00:02,728\r\n\u00bfPor qu\u00e9 tienen que hacer eso?\r\n');
    expect(subtitleCharset(buf, 'eng')).toBe('windows-1252');
    expect(decodeSubtitle(buf, 'eng')).toContain('¿Por qué tienen');
  });

  it('picks the code page from the language, or from the bytes when there is none', () => {
    expect(subtitleCharset(cyr, 'rus')).toBe('windows-1251');
    expect(subtitleCharset(cyr, null)).toBe('windows-1251');
    expect(decodeSubtitle(cyr, null)).toBe('Привет, как дела?');
    expect(subtitleCharset(Buffer.from([0x61, 0xe9, 0x62, 0x63]), 'pol')).toBe('windows-1250');
  });

  it('guesses the language of a Windows-1252 file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'charset-'));
    const file = path.join(dir, 'film.srt');
    const line = 'No s\u00e9 por qu\u00e9 tienen que hacer eso, pero es lo que hay y no hay m\u00e1s que hablar de la casa.';
    fs.writeFileSync(file, cp1252(Array.from({ length: 20 }, (_, i) => `${i + 1}\r\n00:00:0${i % 10},000 --> 00:00:0${i % 10},900\r\n${line}\r\n`).join('\r\n')));
    expect(guessSidecarLanguage(file, 'subrip')).toBe('spa');
  });
});
