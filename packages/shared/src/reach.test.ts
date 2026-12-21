import { describe, expect, it } from 'vitest';
import { addressReach } from './reach';

describe('addressReach', () => {
  it('keeps this computer and its network local', () => {
    for (const a of [
      'http://127.0.0.1:6739',
      'http://localhost:6739',
      'http://[::1]:6739',
      'http://192.168.1.20:6739',
      'http://10.0.0.5',
      'http://172.20.1.1',
      'http://my-pc:6739',
      'http://nas.local',
      'http://169.254.10.1',
      'http://[fd12:3456::1]',
    ])
      expect(addressReach(a), a).toBe('local');
  });

  it('knows Tailscale addresses', () => {
    expect(addressReach('https://box.tailnet.ts.net')).toBe('tailnet');
    expect(addressReach('http://100.101.102.103:6739')).toBe('tailnet');
  });

  it('treats domains and public IPs as reachable from anywhere', () => {
    expect(addressReach('https://opex.example.com')).toBe('public');
    expect(addressReach('http://203.0.113.7:8080')).toBe('public');
  });

  it('rejects what isn’t an http(s) address', () => {
    expect(addressReach('')).toBeNull();
    expect(addressReach('opex.example.com')).toBeNull();
    expect(addressReach('ftp://opex.example.com')).toBeNull();
  });
});
