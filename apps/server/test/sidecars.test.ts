import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { dropVttCopies } from '../src/library/scanner';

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
