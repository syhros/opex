import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { dialogueText, guessLanguage, guessSidecarLanguage, sidecarLanguage } from '../src/library/subtitleLanguage';

/** An SRT built from lines of dialogue, repeated so there's enough to read. */
function srt(lines: string[], times = 12): string {
  const cues: string[] = [];
  let n = 1;
  for (let r = 0; r < times; r++) {
    for (const l of lines) {
      const s = n * 2;
      cues.push(`${n}\n00:00:${String(s % 60).padStart(2, '0')},000 --> 00:00:${String((s + 1) % 60).padStart(2, '0')},500\n${l}\n`);
      n++;
    }
  }
  return cues.join('\n');
}

const EN = ['I don’t know what you want from me.', 'Is that the car you were talking about?', 'We have to go, it is not safe here.', 'What are you doing with my phone?'];
const ES = ['No sé qué quieres de mí.', '¿Es el coche del que me hablabas?', 'Tenemos que irnos, no es seguro aquí.', '¿Qué estás haciendo con mi teléfono? Eso no está bien.'];
const FR = ['Je ne sais pas ce que vous voulez.', 'C’est la voiture dont tu parlais ?', 'Il faut partir, ce n’est pas sûr ici.', 'Qu’est-ce que tu fais avec mon téléphone ? Je suis là.'];
const DE = ['Ich weiß nicht, was du von mir willst.', 'Ist das das Auto, von dem du gesprochen hast?', 'Wir müssen gehen, es ist hier nicht sicher.', 'Was machst du mit meinem Telefon? Das ist nicht gut.'];
const JA = ['あなたが何を望んでいるのか分からない。', 'それはあなたが話していた車ですか？', '行かなければならない、ここは安全じゃない。', '私の電話で何をしているの？'];

describe('guessLanguage', () => {
  it('reads the dialogue, not the cue numbers, timings or tags', () => {
    expect(dialogueText('1\n00:00:01,000 --> 00:00:02,000\n<i>Hello</i> there\n')).toBe(' Hello  there');
    expect(dialogueText('Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\an8}Hello\\Nthere')).toBe(' Hello there');
  });

  it('tells common languages apart', () => {
    expect(guessLanguage(srt(EN))).toBe('eng');
    expect(guessLanguage(srt(ES))).toBe('spa');
    expect(guessLanguage(srt(FR))).toBe('fre');
    expect(guessLanguage(srt(DE))).toBe('ger');
    expect(guessLanguage(srt(JA))).toBe('jpn');
  });

  it('says nothing when there is too little to go on, or no clear winner', () => {
    expect(guessLanguage(srt(EN, 1))).toBeNull();
    expect(guessLanguage(srt([...EN, ...ES, ...FR, ...DE], 4))).toBeNull();
    expect(guessLanguage(srt(['♪ ♪', '[MUSIC]', '...'], 40))).toBeNull();
  });
});

describe('guessSidecarLanguage', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sublang-'));
  const write = (name: string, data: string | Buffer) => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, data);
    return p;
  };

  it('reads UTF-8 (with a byte-order mark) and UTF-16 files', () => {
    expect(guessSidecarLanguage(write('a.srt', `\uFEFF${srt(EN)}`), 'subrip')).toBe('eng');
    expect(guessSidecarLanguage(write('b.srt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(srt(ES), 'utf16le')])), 'subrip')).toBe('spa');
  });

  it('leaves image subtitles and unreadable files alone', () => {
    expect(guessSidecarLanguage(write('c.sup', 'PG'), 'hdmv_pgs_subtitle')).toBeNull();
    expect(guessSidecarLanguage(path.join(dir, 'missing.srt'), 'subrip')).toBeNull();
  });

  it('checks a name tag against the text, for languages it knows', () => {
    // Real: National Treasure's ".en.srt" is Spanish.
    expect(sidecarLanguage(write('nt.en.srt', srt(ES)), 'subrip', 'eng')).toBe('spa');
    expect(sidecarLanguage(write('ok.en.srt', srt(EN)), 'subrip', 'eng')).toBe('eng');
    expect(sidecarLanguage(write('x.srt', srt(DE)), 'subrip', null)).toBe('ger');
    // Real: Requiem for a Dream's ".no.srt" reads as Swedish (no Norwegian here): the tag stands.
    expect(sidecarLanguage(write('r.no.srt', srt(DE)), 'subrip', 'nor')).toBe('nor');
    // Too little text to tell: the tag stands.
    expect(sidecarLanguage(write('short.en.srt', srt(ES, 1)), 'subrip', 'eng')).toBe('eng');
  });
});
