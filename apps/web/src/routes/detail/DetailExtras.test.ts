import { describe, expect, it } from 'vitest';
import type { StreamInfo } from '@opex/shared';
import { audioSummary, subtitleSummary } from './DetailExtras';

const st = (o: Partial<StreamInfo>): StreamInfo =>
  ({ id: 1, index: 0, type: 'audio', codec: 'aac', codecName: 'AAC', profile: null, bitDepth: null, width: null, height: null, fps: null, hdr: null, channels: 2, channelLayout: 'Stereo', language: 'eng', languageName: 'English', title: null, isDefault: false, isForced: false, isSdh: false, ...o }) as StreamInfo;

describe('detail language summaries', () => {
  it('groups audio formats by language', () => {
    expect(audioSummary([st({ codecName: 'Dolby TrueHD', channelLayout: '7.1' }), st({}), st({ languageName: 'French', codecName: 'AC-3', channelLayout: '5.1' })])).toBe(
      'English (Dolby TrueHD 7.1, AAC Stereo), French (AC-3 5.1)',
    );
  });
  it('lists subtitle languages with SDH/forced tags', () => {
    expect(subtitleSummary([st({ type: 'subtitle' }), st({ type: 'subtitle', isSdh: true }), st({ type: 'subtitle', languageName: 'Spanish', isForced: true })])).toBe('English (SDH), Spanish (Forced)');
  });
});
