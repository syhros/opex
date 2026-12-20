import { describe, expect, it } from 'vitest';
import { mediaErrorText } from './PlayerPage';

describe('mediaErrorText', () => {
  it('says what went wrong in plain words, not the browser’s pipeline message', () => {
    expect(mediaErrorText({ code: 2 })).toBe('This video stopped: the connection to opex dropped.');
    expect(mediaErrorText({ code: 3 })).toMatch(/couldn’t be decoded/);
    expect(mediaErrorText({ code: 4 })).toMatch(/can’t play this video/);
    expect(mediaErrorText({ code: 1 })).toBe('This video couldn’t be played.');
  });
});
