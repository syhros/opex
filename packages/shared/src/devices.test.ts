import { describe, expect, it } from 'vitest';
import { addressPlace, describeUserAgent } from './devices';

describe('describeUserAgent', () => {
  it('names common browsers and devices', () => {
    expect(describeUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36')).toEqual({ name: 'Chrome on Windows', kind: 'desktop' });
    expect(describeUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0').name).toBe('Edge on Windows');
    expect(describeUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1')).toEqual({ name: 'Safari on iPhone', kind: 'phone' });
    expect(describeUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1').kind).toBe('tablet');
    expect(describeUserAgent('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36').name).toBe('Chrome on Android phone');
    expect(describeUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 14.1; rv:133.0) Gecko/20100101 Firefox/133.0').name).toBe('Firefox on Mac');
  });

  it('knows the opex desktop app', () => {
    expect(describeUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) opex/1.0.4 Chrome/130.0.0.0 Electron/33.2.0 Safari/537.36')).toEqual({ name: 'opex for Windows', kind: 'app' });
  });

  it('copes with nothing to go on', () => {
    expect(describeUserAgent(null)).toEqual({ name: 'Unknown device', kind: 'unknown' });
    expect(describeUserAgent('curl/8.4.0').kind).toBe('unknown');
  });
});

describe('addressPlace', () => {
  it('says where an address is', () => {
    expect(addressPlace('127.0.0.1')).toBe('this network');
    expect(addressPlace('::ffff:192.168.1.5')).toBe('this network');
    expect(addressPlace('::1')).toBe('this network');
    expect(addressPlace('100.101.102.103')).toBe('Tailscale');
    expect(addressPlace('203.0.113.9')).toBe('elsewhere');
    expect(addressPlace(null)).toBeNull();
  });
});
