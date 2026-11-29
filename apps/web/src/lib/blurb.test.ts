import { describe, expect, it } from 'vitest';
import { blurbCandidates, splitSentences } from './blurb';

describe('splitSentences', () => {
  it('splits on sentence ends but not on initials or titles', () => {
    expect(splitSentences('The untold story of Katherine G. Johnson at NASA. They crossed every line. Dr. Strange helps.')).toEqual([
      'The untold story of Katherine G. Johnson at NASA.',
      'They crossed every line.',
      'Dr. Strange helps.',
    ]);
  });
  it('keeps closing quotes with their sentence', () => {
    expect(splitSentences('He said "Run!" Then he ran.')).toEqual(['He said "Run!"', 'Then he ran.']);
  });
  it('returns one sentence for text without ends', () => {
    expect(splitSentences('No full stop here')).toEqual(['No full stop here']);
  });
});

describe('blurbCandidates', () => {
  it('offers the whole overview, then shorter sentence runs, then the tagline', () => {
    expect(blurbCandidates('One. Two. Three.', 'A tagline.')).toEqual(['One. Two. Three.', 'One. Two.', 'One.', 'A tagline.']);
  });
  it('copes with a missing overview or tagline', () => {
    expect(blurbCandidates(null, 'Tag')).toEqual(['Tag']);
    expect(blurbCandidates('Only.', null)).toEqual(['Only.']);
    expect(blurbCandidates('', '')).toEqual([]);
  });
});
