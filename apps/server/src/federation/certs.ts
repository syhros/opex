/**
 * A self-signed certificate for the sharing port in router mode, made with Node's own crypto
 * (an EC P-256 key and a minimal X.509 v3 certificate, DER-encoded here). Friends' servers
 * don't trust it through a CA: they pin its SHA-256 fingerprint, which travels in the invite.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// ── Minimal DER encoding ──────────────────────────────────────────────────────
function len(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
const tlv = (tag: number, body: Buffer) => Buffer.concat([Buffer.from([tag]), len(body.length), body]);
const seq = (...parts: Buffer[]) => tlv(0x30, Buffer.concat(parts));
const set = (...parts: Buffer[]) => tlv(0x31, Buffer.concat(parts));
/**
 * A non-negative INTEGER from big-endian bytes, in DER's shortest form: redundant leading zero
 * bytes are dropped (OpenSSL refuses them as "illegal padding"; a random serial starts with
 * one now and then) and a zero byte is added when the top bit would read as negative.
 */
export function derInteger(b: Buffer): Buffer {
  let i = 0;
  while (i < b.length - 1 && b[i] === 0 && !(b[i + 1]! & 0x80)) i++;
  const v = b.length ? b.subarray(i) : Buffer.from([0]);
  return tlv(0x02, v[0]! & 0x80 ? Buffer.concat([Buffer.from([0]), v]) : v);
}
const int = derInteger;
const utf8 = (s: string) => tlv(0x0c, Buffer.from(s, 'utf8'));
const bitString = (b: Buffer) => tlv(0x03, Buffer.concat([Buffer.from([0]), b]));
const octets = (b: Buffer) => tlv(0x04, b);
const ctx = (n: number, body: Buffer, constructed = true) => tlv((constructed ? 0xa0 : 0x80) | n, body);
function oid(dotted: string): Buffer {
  const parts = dotted.split('.').map(Number);
  const out = [40 * parts[0]! + parts[1]!];
  for (const p of parts.slice(2)) {
    const stack: number[] = [p & 0x7f];
    let v = p >> 7;
    while (v > 0) {
      stack.unshift((v & 0x7f) | 0x80);
      v >>= 7;
    }
    out.push(...stack);
  }
  return tlv(0x06, Buffer.from(out));
}
function time(d: Date): Buffer {
  // UTCTime for 1950–2049, GeneralizedTime after.
  const iso = d.toISOString().replace(/[-:T]/g, '').slice(0, 14);
  return d.getUTCFullYear() < 2050 ? tlv(0x17, Buffer.from(`${iso.slice(2)}Z`)) : tlv(0x18, Buffer.from(`${iso}Z`));
}

const ECDSA_SHA256 = seq(oid('1.2.840.10045.4.3.2'));

export interface ShareCert {
  key: string;
  cert: string;
  /** SHA-256 of the DER certificate, base64url (what invites carry and friends pin). */
  fingerprint: string;
}

export function fingerprintOf(certPem: string): string {
  const der = new crypto.X509Certificate(certPem).raw;
  return crypto.createHash('sha256').update(der).digest('base64url');
}

/** A random, positive, non-zero 16-byte serial number. */
function serialNumber(): Buffer {
  const b = crypto.randomBytes(16);
  b[0] = b[0]! & 0x7f || 0x01;
  return b;
}

/** A new self-signed certificate for `hosts` (DNS names or IPs), valid for 20 years. */
export function createShareCert(hosts: string[], now = new Date()): ShareCert {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const name = seq(set(seq(oid('2.5.4.3'), utf8('opex sharing'))));
  const san = hosts.map((h) => (/^\d{1,3}(\.\d{1,3}){3}$/.test(h) ? ctx(7, Buffer.from(h.split('.').map(Number)), false) : ctx(2, Buffer.from(h, 'ascii'), false)));
  const extensions = ctx(
    3,
    seq(
      seq(oid('2.5.29.19'), octets(seq())), // basicConstraints: not a CA
      ...(san.length ? [seq(oid('2.5.29.17'), octets(seq(...san)))] : []),
    ),
  );
  const until = new Date(now);
  until.setUTCFullYear(until.getUTCFullYear() + 20);
  const tbs = seq(
    ctx(0, int(Buffer.from([2]))), // v3
    int(serialNumber()),
    ECDSA_SHA256,
    name,
    seq(time(now), time(until)),
    name,
    spki,
    extensions,
  );
  const signature = crypto.sign('sha256', tbs, privateKey);
  const der = seq(tbs, ECDSA_SHA256, bitString(signature));
  const cert = `-----BEGIN CERTIFICATE-----\n${der.toString('base64').replace(/(.{64})/g, '$1\n').replace(/\n$/, '')}\n-----END CERTIFICATE-----\n`;
  const key = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  return { key, cert, fingerprint: crypto.createHash('sha256').update(der).digest('base64url') };
}

/** The sharing certificate in the data folder, created on first use (and kept: friends pin it). */
export function loadOrCreateShareCert(dataDir: string, hosts: string[]): ShareCert {
  const keyFile = path.join(dataDir, 'sharing-key.pem');
  const certFile = path.join(dataDir, 'sharing-cert.pem');
  try {
    const key = fs.readFileSync(keyFile, 'utf8');
    const cert = fs.readFileSync(certFile, 'utf8');
    return { key, cert, fingerprint: fingerprintOf(cert) };
  } catch {
    const made = createShareCert(hosts);
    fs.writeFileSync(keyFile, made.key, { mode: 0o600 });
    fs.writeFileSync(certFile, made.cert);
    return made;
  }
}
