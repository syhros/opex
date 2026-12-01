import { describe, expect, it } from 'vitest';
import { addressReach, partyInviteUrl } from './reach';

describe('addressReach', () => {
  it('keeps this computer and its network local', () => {
    for (const a of [
      'http://127.0.0.1:8180',
      'http://localhost:6739',
      'http://[::1]:6739',
      'http://192.168.1.20:8180',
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
    expect(addressReach('https://my-pc.tail1234.ts.net')).toBe('tailnet');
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

describe('partyInviteUrl', () => {
  it('uses your own address when it reaches past this network', () => {
    expect(partyInviteUrl('ABC234', { publicUrl: 'https://opex.example.com/', tailnetUrl: 'https://my-pc.tail1234.ts.net' })).toEqual({
      url: 'https://opex.example.com/party/ABC234',
      reach: 'public',
    });
  });

  it('falls back to the Tailscale address', () => {
    expect(partyInviteUrl('ABC234', { publicUrl: '', tailnetUrl: 'https://my-pc.tail1234.ts.net' })).toEqual({
      url: 'https://my-pc.tail1234.ts.net/party/ABC234',
      reach: 'tailnet',
    });
  });

  it('gives no link with no remote address', () => {
    expect(partyInviteUrl('ABC234', {})).toEqual({ url: null, reach: null });
  });

  it('gives no link when the only address is this computer or its network', () => {
    expect(partyInviteUrl('ABC234', { publicUrl: 'http://127.0.0.1:8180' })).toEqual({ url: null, reach: null });
    expect(partyInviteUrl('ABC234', { publicUrl: 'http://192.168.1.20:8180', tailnetUrl: null })).toEqual({ url: null, reach: null });
  });
});
