import type { DeviceSession } from '@opex/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { call } from './browse-seed';
import { createTestEnv, type TestEnv } from './helpers';

let env: TestEnv;
let samId: number;

const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function signIn(ua: string, ip = '192.168.1.20'): Promise<string> {
  const res = await env.app.inject({ method: 'POST', url: '/api/auth/login', remoteAddress: ip, headers: { 'user-agent': ua }, payload: { username: 'sam', password: 'longenough1' } });
  expect(res.statusCode).toBe(200);
  const set = res.headers['set-cookie'];
  return ((Array.isArray(set) ? set[0] : set) ?? '').split(';')[0] ?? '';
}

beforeEach(async () => {
  env = await createTestEnv();
  samId = (await call<{ id: number }>(env, 'POST', '/api/admin/users', { username: 'sam', password: 'longenough1' })).body.id;
});
afterEach(async () => {
  await env.close();
});

describe('signed-in devices', () => {
  it('lists your sign-ins by device, marks this one, and signs others out', async () => {
    const phone = await signIn(PHONE, '203.0.113.9');
    const pc = await signIn(PC);
    const mine = await call<DeviceSession[]>(env, 'GET', '/api/me/sessions', undefined, pc);
    expect(mine.status).toBe(200);
    expect(mine.body.map((s) => [s.name, s.current, s.where])).toEqual(
      expect.arrayContaining([
        ['Chrome on Windows', true, 'this network'],
        ['Safari on iPhone', false, 'elsewhere'],
      ]),
    );
    // No cookie values leave the server: ids are short and aren't the token.
    for (const s of mine.body) expect(s.id).toMatch(/^[0-9a-f]{16}$/);

    const phoneRow = mine.body.find((s) => !s.current)!;
    const thisRow = mine.body.find((s) => s.current)!;
    expect((await call(env, 'DELETE', `/api/me/sessions/${thisRow.id}`, undefined, pc)).status).toBe(400);
    expect((await call(env, 'DELETE', `/api/me/sessions/${phoneRow.id}`, undefined, pc)).status).toBe(200);
    // The phone is signed out at once.
    expect((await call(env, 'GET', '/api/auth/me', undefined, phone)).status).toBe(401);
    expect((await call(env, 'GET', '/api/auth/me', undefined, pc)).status).toBe(200);

    const tablet = await signIn(PHONE);
    const out = await call<{ ended: number }>(env, 'POST', '/api/me/sessions/sign-out-others', undefined, pc);
    expect(out.body.ended).toBe(1);
    expect((await call(env, 'GET', '/api/auth/me', undefined, tablet)).status).toBe(401);
    expect((await call<DeviceSession[]>(env, 'GET', '/api/me/sessions', undefined, pc)).body).toHaveLength(1);
  });

  it('can’t touch someone else’s sign-ins, but an admin can', async () => {
    const pc = await signIn(PC);
    const adminRows = await call<DeviceSession[]>(env, 'GET', '/api/me/sessions');
    const adminSid = adminRows.body[0]!.id;
    // Sam can't end the admin's sign-in, or see the admin list.
    expect((await call(env, 'DELETE', `/api/me/sessions/${adminSid}`, undefined, pc)).status).toBe(404);
    expect((await call(env, 'GET', `/api/admin/users/${samId}/sessions`, undefined, pc)).status).toBe(403);

    const sams = await call<DeviceSession[]>(env, 'GET', `/api/admin/users/${samId}/sessions`);
    expect(sams.body).toHaveLength(1);
    expect(sams.body[0]).toMatchObject({ name: 'Chrome on Windows', current: false });
    expect((await call(env, 'DELETE', `/api/admin/users/${samId}/sessions/${sams.body[0]!.id}`)).status).toBe(200);
    expect((await call(env, 'GET', '/api/auth/me', undefined, pc)).status).toBe(401);

    await signIn(PC);
    await signIn(PHONE);
    expect((await call<{ ended: number }>(env, 'DELETE', `/api/admin/users/${samId}/sessions`)).body.ended).toBe(2);
    // An admin signing out all of their own devices keeps this one.
    expect((await call(env, 'DELETE', `/api/admin/users/${env.adminId}/sessions`)).status).toBe(200);
    expect((await call(env, 'GET', '/api/auth/me')).status).toBe(200);
  });
});
