import { describe, expect, it } from 'vitest';
import { audioTitleExtra, subtitleTitleExtra } from '../src/playback/manager';

describe('subtitle track names', () => {
  it('keep what a title says beyond the language and SDH', () => {
    // Split (2025): two English SDH tracks that differ only in their titles.
    expect(subtitleTitleExtra('SDH | Positional', 'English')).toBe('Positional');
    expect(subtitleTitleExtra('SDH | Tonemapped', 'English')).toBe('Tonemapped');
    expect(subtitleTitleExtra('English (Commentary)', 'English')).toBe('Commentary');
    expect(subtitleTitleExtra('Jump scare warnings', 'English')).toBe('Jump scare warnings');
    expect(subtitleTitleExtra('English - Songs & Signs', 'English')).toBe('Songs & Signs');
  });

  it('add nothing when the title only repeats the name', () => {
    for (const t of ['SDH', 'English', 'Forced', 'English [Forced]', 'Full', null]) expect(subtitleTitleExtra(t, 'English')).toBeNull();
  });
});

describe('audio track names', () => {
  // Titles as they are on the audit library's files.
  it('drop codec, channels, rates and language, which the name already says', () => {
    for (const t of [
      'AC-3 5.1',
      'TrueHD 7.1',
      'AC3 5.1-EX',
      'E-AC3 5.1 iTA',
      'E-AC3 5.1 ENG',
      'Dolby Digital 5.1 / 48 kHz / 640 kbps',
      'Dolby TrueHD 5.1 / 48 kHz / 1407 kbps / 16-bit',
      'E-AC3 DD+5.1 1024kbs',
      '[English / DD+ 5.1]',
      'Surround 5.1',
      'Stereo',
      'English',
      null,
    ]) {
      expect(audioTitleExtra(t, t?.includes('iTA') ? 'Italian' : 'English', t?.includes('iTA') ? 'ita' : 'eng'), String(t)).toBeNull();
    }
  });

  it('keep what tells two tracks apart', () => {
    expect(audioTitleExtra('TrueHD Atmos 7.1', 'English', 'eng')).toBe('Atmos');
    expect(audioTitleExtra('TrueHD with Dolby Atmos 7.1', 'English', 'eng')).toBe('Atmos');
    expect(audioTitleExtra('Compatibility Track / Dolby Digital Audio / 5.1 / 48 kHz / 640 kbps', 'English', 'eng')).toBe('Compatibility Track');
    expect(audioTitleExtra('Main Episode', 'English', 'eng')).toBe('Main Episode');
    expect(audioTitleExtra('7.1 Surround Remix (2015)', 'English', 'eng')).toBe('Remix, 2015');
    expect(audioTitleExtra('Commentary by the director', 'English', 'eng')).toBe('Commentary by the director');
  });

  it('drop a title too long to be a name (a release name)', () => {
    expect(audioTitleExtra('GalaxyRG - The.Beekeeper.2024.1080p.AMZN.WEBRip.1400MB.DD5.1.x264-GalaxyRG', 'English', 'eng')).toBeNull();
  });
});
