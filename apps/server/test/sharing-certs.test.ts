import crypto from 'node:crypto';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { createShareCert, derInteger, fingerprintOf } from '../src/federation/certs';
import { isPrivateAddress, parseDescription } from '../src/federation/upnp';
import { validDuckDomain } from '../src/federation/ddns';

describe('sharing certificate', () => {
  it('encodes integers in DER’s shortest form (OpenSSL refuses padded ones)', () => {
    const hex = (bytes: number[]) => derInteger(Buffer.from(bytes)).toString('hex');
    expect(hex([0x00, 0x05])).toBe('020105');
    expect(hex([0x00, 0x00, 0x7f])).toBe('02017f');
    expect(hex([0x80])).toBe('02020080');
    expect(hex([0x00, 0x80])).toBe('02020080');
    expect(hex([0x00, 0x00, 0x80])).toBe('02020080');
    expect(hex([0x00])).toBe('020100');
    expect(hex([0x00, 0x00])).toBe('020100');
  });

  it('every new certificate loads into a TLS server', () => {
    for (let i = 0; i < 200; i++) {
      const c = createShareCert(['alex.duckdns.org']);
      expect(() => https.createServer({ key: c.key, cert: c.cert }).close()).not.toThrow();
    }
  });

  it('is a valid self-signed certificate for the given names', () => {
    const c = createShareCert(['alex.duckdns.org', '203.0.113.7']);
    const x = new crypto.X509Certificate(c.cert);
    expect(x.verify(x.publicKey)).toBe(true);
    expect(x.subject).toContain('opex sharing');
    expect(x.subjectAltName).toContain('DNS:alex.duckdns.org');
    expect(x.subjectAltName).toContain('IP Address:203.0.113.7');
    expect(new Date(x.validTo).getUTCFullYear()).toBeGreaterThan(new Date().getUTCFullYear() + 15);
    expect(fingerprintOf(c.cert)).toBe(c.fingerprint);
  });

  it('serves HTTPS that a client pinning the certificate accepts, and others refuse', async () => {
    const c = createShareCert(['localhost']);
    const server = https.createServer({ key: c.key, cert: c.cert }, (_req, res) => res.end('ok'));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as AddressInfo).port;
    const get = (opts: https.RequestOptions) =>
      new Promise<string>((resolve, reject) => {
        https.get({ host: '127.0.0.1', port, path: '/', ...opts }, (res) => {
          let t = '';
          res.on('data', (d) => (t += d));
          res.on('end', () => resolve(t));
        }).on('error', reject);
      });
    const pinned = await get({ ca: c.cert, checkServerIdentity: (_h, cert) => (cert.fingerprint256 ? undefined : new Error('no cert')) });
    expect(pinned).toBe('ok');
    await expect(get({})).rejects.toThrow();
    const other = createShareCert(['localhost']);
    await expect(get({ ca: other.cert, checkServerIdentity: () => undefined })).rejects.toThrow();
    server.close();
  });
});

describe('router helpers', () => {
  it('finds the WAN connection service in a router description', () => {
    const xml = `<root><URLBase>http://192.168.1.1:5000/</URLBase><device><serviceList>
      <service><serviceType>urn:schemas-upnp-org:service:Layer3Forwarding:1</serviceType><controlURL>/l3f</controlURL></service>
      <service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><controlURL>/ctl/IPConn</controlURL></service>
    </serviceList></device></root>`;
    expect(parseDescription(xml, 'http://192.168.1.1:5000/rootDesc.xml')).toEqual({
      controlUrl: 'http://192.168.1.1:5000/ctl/IPConn',
      serviceType: 'urn:schemas-upnp-org:service:WANIPConnection:1',
    });
    expect(parseDescription('<root/>', 'http://x/')).toBeNull();
  });

  it('spots a router without a public address (CGNAT or double NAT)', () => {
    expect(isPrivateAddress('100.72.1.2')).toBe(true);
    expect(isPrivateAddress('192.168.0.2')).toBe(true);
    expect(isPrivateAddress('10.1.1.1')).toBe(true);
    expect(isPrivateAddress('81.2.69.142')).toBe(false);
  });

  it('accepts DuckDNS names only', () => {
    expect(validDuckDomain('alex-movies')).toBe(true);
    expect(validDuckDomain('alex.duckdns.org')).toBe(false);
    expect(validDuckDomain('')).toBe(false);
  });
});
