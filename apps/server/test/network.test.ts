import { describe, expect, it } from 'vitest';
import { isLocalAddress, isLocalViewer, isTailnetAddress } from '../src/http/network';

describe('isLocalAddress', () => {
  it('counts this machine and the home network as local', () => {
    for (const ip of ['127.0.0.1', '::1', '::ffff:192.168.1.20', '10.0.0.5', '172.20.1.1', '192.168.0.9', 'fd12:3456::1', 'fe80::1']) {
      expect(isLocalAddress(ip), ip).toBe(true);
    }
  });
  it('treats the tailnet as remote: a phone on mobile data connects that way', () => {
    for (const ip of ['100.101.102.103', '100.64.0.1', '::ffff:100.100.1.2', 'fd7a:115c:a1e0::1', 'fd7a:115c:a1e0:ab12::5']) {
      expect(isTailnetAddress(ip), ip).toBe(true);
      expect(isLocalAddress(ip), ip).toBe(false);
    }
  });
  it('treats everything else as remote', () => {
    for (const ip of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '2001:4860::1', '', undefined, 'not-an-ip']) {
      expect(isLocalAddress(ip), String(ip)).toBe(false);
    }
  });
});

describe('isLocalViewer', () => {
  it('a request handed on by tailscale serve (loopback, *.ts.net host) is remote', () => {
    expect(isLocalViewer('127.0.0.1', 'my-pc.tailnet.ts.net')).toBe(false);
    expect(isLocalViewer('::1', 'MY-PC.tailnet.ts.net:443')).toBe(false);
  });
  it('the same PC or the home network by address or name is local', () => {
    expect(isLocalViewer('127.0.0.1', 'localhost:8080')).toBe(true);
    expect(isLocalViewer('192.168.1.20', '192.168.1.10:8080')).toBe(true);
    expect(isLocalViewer('100.101.102.103', '100.90.1.1:8080')).toBe(false);
  });
});

describe('Tailscale installed while opex runs', () => {
  it('is found on the next look without a restart', async () => {
    const { Tailscale } = await import('../src/federation/tailscale');
    let installed = false;
    const ts = new Tailscale(
      () => (installed ? '/usr/bin/tailscale' : null),
      async () => ({ code: 0, stdout: JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'pc.tailnet.example.' } }), stderr: '' }),
    );
    expect((await ts.status()).installed).toBe(false);
    installed = true;
    expect(await ts.status()).toMatchObject({ installed: true, running: true });
  });
});
