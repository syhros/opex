import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ipKey, LoginThrottle } from '../src/auth/loginThrottle';
import { createTestEnv, type TestEnv } from './helpers';

describe('rate-limit keys', () => {
  it('keys IPv6 by its /64, so one connection can’t dodge the limit by changing address', () => {
    expect(ipKey('2001:db8:1:2:aaaa::1')).toBe('2001:db8:1:2::/64');
    expect(ipKey('2001:db8:1:2:ffff:ffff:ffff:ffff')).toBe('2001:db8:1:2::/64');
    expect(ipKey('2001:0db8:0001:0002::5')).toBe('2001:db8:1:2::/64');
    expect(ipKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(ipKey('fe80::1%eth0')).toBe('fe80:0:0:0::/64');
    expect(ipKey('::1')).toBe('0:0:0:0::/64');
  });

  it('keys IPv4, including IPv4 written as IPv6, by the address', () => {
    expect(ipKey('192.168.1.20')).toBe('192.168.1.20');
    expect(ipKey('::ffff:192.168.1.20')).toBe('192.168.1.20');
  });
});

describe('failed sign-ins per username', () => {
  it('refuses a username after too many failures until the window passes, and forgets on success', () => {
    let t = 0;
    const th = new LoginThrottle(3, 60_000, () => t);
    for (let i = 0; i < 3; i++) th.failed('Admin');
    expect(th.retryAfter('admin')).toBe(60);
    t = 30_000;
    expect(th.retryAfter('ADMIN')).toBe(30);
    t = 60_000;
    expect(th.retryAfter('admin')).toBeNull();
    th.failed('sam');
    th.failed('sam');
    th.succeeded('sam');
    th.failed('sam');
    th.failed('sam');
    expect(th.retryAfter('sam')).toBeNull();
  });

  it('can’t be grown without end by made-up usernames', () => {
    const th = new LoginThrottle(1, 60_000, () => 0, 100);
    for (let i = 0; i < 1000; i++) th.failed(`u${i}`);
    expect((th as unknown as { fails: Map<string, unknown> }).fails.size).toBeLessThanOrEqual(100);
    expect(th.retryAfter('u999')).not.toBeNull();
  });
});

describe('guessing one account from many addresses', () => {
  let env: TestEnv;
  beforeAll(async () => {
    env = await createTestEnv();
  });
  afterAll(() => env.close());

  const login = (password: string, remoteAddress: string, headers: Record<string, string> = {}) =>
    env.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password }, remoteAddress, headers });

  it('stops after 20 wrong passwords even when each comes from a different machine', async () => {
    for (let i = 0; i < 20; i++) expect((await login('wrong-password', `10.0.${i}.1`)).statusCode).toBe(401);
    const blocked = await login('password123', '10.0.99.1');
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toMatchObject({ error: 'too_many_attempts' });
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    // The owner, at the server itself, is never locked out; signing in clears the count.
    expect((await login('password123', '127.0.0.1')).statusCode).toBe(200);
    expect((await login('password123', '10.0.99.1')).statusCode).toBe(200);
  });

  it('treats a proxied request from loopback as remote', async () => {
    for (let i = 0; i < 20; i++) await login('wrong-password', `10.1.${i}.1`);
    expect((await login('password123', '127.0.0.1', { 'x-forwarded-for': '203.0.113.9' })).statusCode).toBe(429);
  });
});
