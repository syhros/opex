import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { matchSidecar } from '../src/library/parser';
import { dropPromos, dropSameFiles, dropVttCopies, sidecarsFor } from '../src/library/scanner';

describe('dropVttCopies', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecars-'));
  const sub = (name: string, bytes: number) => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, 'x'.repeat(bytes));
    return p;
  };

  it('keeps the .srt of an .srt/.vtt pair with the same lines', () => {
    // A real pair: 35,184 and 35,200 bytes.
    const srt = sub('Film.en.srt', 35_184);
    const vtt = sub('Film.en.vtt', 35_200);
    expect(dropVttCopies([srt, vtt])).toEqual([srt]);
  });

  it('keeps a .vtt that is on its own, or clearly different from the .srt', () => {
    const alone = sub('Other.en.vtt', 1000);
    const srt = sub('Cut.en.srt', 10_000);
    const longer = sub('Cut.en.vtt', 30_000);
    const fr = sub('Cut.fr.vtt', 10_000);
    expect(dropVttCopies([alone, srt, longer, fr])).toEqual([alone, srt, longer, fr]);
  });
});

describe('subtitle files named their own way', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loose-'));
  const put = (rel: string, text = '') => {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
    return p;
  };
  const cues = (n: number, line: (i: number) => string) =>
    Array.from({ length: n }, (_, i) => `${i + 1}\n00:00:${String(i % 60).padStart(2, '0')},000 --> 00:00:${String(i % 60).padStart(2, '0')},900\n${line(i)}\n`).join('\n');

  it('reads a lone film’s Subs folder (YTS, RARBG), by the last language word', () => {
    const film = put('Lift (2024)/Lift.2024.1080p.mkv');
    const subs = [put('Lift (2024)/Subs/hun.srt'), put('Lift (2024)/Subs/European.spa.srt'), put('Lift (2024)/Subs/English.eng.srt'), put('Lift (2024)/No.Time.en.srt')];
    const got = subs.map((s) => matchSidecar(film, s, { alone: true }));
    expect(got.map((g) => g?.language)).toEqual(['hun', 'spa', 'eng', 'eng']);
    expect(got[1]?.title).toBe('European');
    expect(got[2]?.title).toBeNull();
    // Not the only video in the folder: a name that isn't the video's isn't taken.
    expect(matchSidecar(film, subs[0]!)).toBeNull();
  });

  it('reads "hi" as hearing impaired, not Hindi, in a loosely named file', () => {
    const film = put('Heat (1995)/Heat.1995.1080p.mkv');
    const enHi = matchSidecar(film, put('Heat (1995)/Subs/Heat.en.hi.srt'), { alone: true });
    expect([enHi?.language, enHi?.sdh]).toEqual(['eng', true]);
    const hindi = matchSidecar(film, put('Heat (1995)/Subs/14_Hindi.srt'), { alone: true });
    expect([hindi?.language, hindi?.sdh]).toEqual(['hin', false]);
  });

  it('reads Subs/<episode>/ in a season folder (RARBG TV)', () => {
    const ep = put('Show/Season 01/Show.S01E01.1080p-RARBG.mp4');
    const own = put('Show/Season 01/Subs/Show.S01E01.1080p-RARBG/4_English.srt');
    const other = put('Show/Season 01/Subs/Show.S01E02.1080p-RARBG/4_English.srt');
    expect(matchSidecar(ep, own)?.language).toBe('eng');
    expect(matchSidecar(ep, other)).toBeNull();
  });

  it('swaps forced back when the names are the wrong way round (FTWD S07, RARBG)', () => {
    const ep = put('FTWD/Show.S07E04.mp4');
    const named = put('FTWD/Show.S07E04.forced.eng.srt', cues(750, (i) => `Line ${i}.`));
    const tiny = put('FTWD/Show.S07E04.eng.srt', cues(1, () => 'Foreign line.'));
    const got = sidecarsFor(ep, [named, tiny]);
    expect(got.map((g) => [path.basename(g.path), g.forced])).toEqual([
      ['Show.S07E04.eng.srt', true],
      ['Show.S07E04.forced.eng.srt', false],
    ]);
  });

  it('tells a forced and an SDH file from the full one by their lines', () => {
    const film = put('Room/Room.mp4');
    const full = put('Room/Subs/2_English.srt', cues(400, (i) => `Line ${i} of what they say.`));
    const sdh = put('Room/Subs/3_English.srt', cues(420, (i) => (i % 5 ? `Line ${i}.` : '[door slams]')));
    const forced = put('Room/Subs/4_English.srt', cues(30, (i) => `Foreign line ${i}.`));
    const got = sidecarsFor(film, [full, sdh, forced], true);
    expect(got.map((g) => [path.basename(g.path), g.forced, g.sdh])).toEqual([
      ['2_English.srt', false, false],
      ['3_English.srt', false, true],
      ['4_English.srt', true, false],
    ]);
  });
});

describe('a subtitle file kept twice', () => {
  it('is one track, the copy named after the video', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'twice-'));
    const ep = path.join(root, 'Show.S01E01.mp4');
    fs.writeFileSync(ep, '');
    fs.mkdirSync(path.join(root, 'Subs', 'Show.S01E01'), { recursive: true });
    const named = path.join(root, 'Show.S01E01.eng.srt');
    const copy = path.join(root, 'Subs', 'Show.S01E01', '4_English.srt');
    const other = path.join(root, 'Subs', 'Show.S01E01', '5_English.srt');
    fs.writeFileSync(copy, '1\n00:00:01,000 --> 00:00:02,000\nHello.\n');
    fs.writeFileSync(named, '1\n00:00:01,000 --> 00:00:02,000\nHello.\n');
    fs.writeFileSync(other, '1\n00:00:01,000 --> 00:00:02,000\nHullo.\n');
    expect(dropSameFiles([copy, named, other], ep)).toEqual([named, other]);
  });

  it('keeps two files named for the video, even when they hold the same lines', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'twice-'));
    const film = path.join(root, 'Film (2008).mp4');
    fs.writeFileSync(film, '');
    const plain = path.join(root, 'Film (2008).en.srt');
    const sdh = path.join(root, 'Film (2008).en.sdh.srt');
    for (const f of [plain, sdh]) fs.writeFileSync(f, '1\n00:00:01,000 --> 00:00:02,000\nLine 1\n');
    expect(dropSameFiles([plain, sdh], film)).toEqual([plain, sdh]);
  });
});

describe('release-group promo clips', () => {
  const MB = 1024 * 1024;
  const sizes: Record<string, number> = {};
  const stat = async (p: string) => sizes[p]!;
  it('leaves out a tiny clip beside the film', async () => {
    Object.assign(sizes, { 'a/ETRG.mp4': 3 * MB, 'a/Final Destination 2 (2003).mp4': 1400 * MB, 'b/KINGDOM  RG.mkv': 2.8 * MB, 'b/Red One  2024 1080p.mkv': 4600 * MB });
    expect(await dropPromos(['a/ETRG.mp4', 'a/Final Destination 2 (2003).mp4'], stat)).toEqual(['a/Final Destination 2 (2003).mp4']);
    expect(await dropPromos(['b/KINGDOM  RG.mkv', 'b/Red One  2024 1080p.mkv'], stat)).toEqual(['b/Red One  2024 1080p.mkv']);
  });
  it('keeps short episodes and versions that name what they are', async () => {
    Object.assign(sizes, { 's/Show S01E01.mp4': 900 * MB, 's/Show S01E02 webisode.mp4': 12 * MB, 'f/Film (2001).mkv': 8000 * MB, 'f/Film (2001) 480p.mp4': 60 * MB, 'g/Film.mkv': 900 * MB, 'g/Other.mkv': 700 * MB });
    expect(await dropPromos(['s/Show S01E01.mp4', 's/Show S01E02 webisode.mp4'], stat)).toHaveLength(2);
    expect(await dropPromos(['f/Film (2001).mkv', 'f/Film (2001) 480p.mp4'], stat)).toHaveLength(2);
    expect(await dropPromos(['g/Film.mkv', 'g/Other.mkv'], stat)).toHaveLength(2);
  });
});
