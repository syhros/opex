import { describe, expect, it } from 'vitest';
import { installPlatform, shouldOfferInstall } from './install';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const IPAD_AS_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';

const env = (userAgent: string, more: Partial<Parameters<typeof shouldOfferInstall>[0]> = {}) => ({
  userAgent,
  maxTouchPoints: 0,
  coarsePointer: false,
  standalone: false,
  desktopApp: false,
  ...more,
});

describe('installPlatform', () => {
  it('knows iPhones, iPads that ask for the desktop site, and Android', () => {
    expect(installPlatform(env(IPHONE, { maxTouchPoints: 5 }))).toBe('ios');
    expect(installPlatform(env(IPAD_AS_MAC, { maxTouchPoints: 5 }))).toBe('ios');
    expect(installPlatform(env(ANDROID, { maxTouchPoints: 5 }))).toBe('android');
    expect(installPlatform(env(IPAD_AS_MAC))).toBe('other'); // a real Mac
  });
});

describe('shouldOfferInstall', () => {
  it('offers it in a phone browser', () => {
    expect(shouldOfferInstall(env(IPHONE, { maxTouchPoints: 5, coarsePointer: true }))).toBe(true);
    expect(shouldOfferInstall(env(ANDROID, { maxTouchPoints: 5, coarsePointer: true }))).toBe(true);
  });

  it('doesn’t offer it once opened from the Home Screen', () => {
    expect(shouldOfferInstall(env(IPHONE, { maxTouchPoints: 5, standalone: true }))).toBe(false);
    expect(shouldOfferInstall(env(ANDROID, { maxTouchPoints: 5, standalone: true }))).toBe(false);
  });

  it('doesn’t offer it on a computer or in the desktop app', () => {
    expect(shouldOfferInstall(env(WINDOWS))).toBe(false);
    expect(shouldOfferInstall(env(WINDOWS, { desktopApp: true, coarsePointer: true, maxTouchPoints: 10 }))).toBe(false);
  });
});
