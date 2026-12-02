import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import type { BackupFile, BackupsInfo, RestoreResult, UpkeepResult } from '@opex/shared';
import { users } from '../src/db/schema';
import { applyStagedRestore, extractTarEntry } from '../src/services/backups';
import { createTestEnv, type TestEnv } from './helpers';

describe('backups', () => {
  let env: TestEnv;
  afterEach(async () => {
    await env?.close();
  });

  const inject = (method: 'GET' | 'POST' | 'DELETE' | 'PUT', url: string, payload?: unknown) =>
    env.app.inject({ method, url, headers: { cookie: env.cookie }, payload: payload as object });

  it('saves a backup in the folder, lists it, downloads it and deletes it', async () => {
    env = await createTestEnv();
    const made = await inject('POST', '/api/admin/backups');
    expect(made.statusCode, made.body).toBe(200);
    const file = made.json<BackupFile>();
    expect(file.kind).toBe('manual');
    expect(fs.existsSync(path.join(env.dir, 'backups', file.name))).toBe(true);

    const info = (await inject('GET', '/api/admin/backups')).json<BackupsInfo>();
    expect(info.files.map((f) => f.name)).toEqual([file.name]);
    expect(info.lastBackup).toMatchObject({ ok: true, name: file.name });
    expect(info.nextBackupAt).not.toBeNull(); // weekly by default

    // The tar holds a usable database.
    const out = path.join(env.dir, 'out.db');
    expect(await extractTarEntry(path.join(env.dir, 'backups', file.name), 'opex.db', out)).toBe(true);
    const db = new Database(out, { readonly: true });
    expect(db.prepare('select username from users').all()).toEqual([{ username: 'admin' }]);
    db.close();
    expect(await extractTarEntry(path.join(env.dir, 'backups', file.name), 'settings.json', path.join(env.dir, 's.json'))).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(env.dir, 's.json'), 'utf8')).settings.backupKeep).toBe(7);

    const dl = await inject('GET', `/api/admin/backups/${file.name}`);
    expect(dl.statusCode).toBe(200);
    expect(dl.rawPayload.length).toBe(file.size);
    expect((await inject('GET', '/api/admin/backups/..%2Ftest.db')).statusCode).toBe(404);

    expect((await inject('DELETE', `/api/admin/backups/${file.name}`)).statusCode).toBe(200);
    expect((await inject('GET', '/api/admin/backups')).json<BackupsInfo>().files).toEqual([]);
  });

  it('keeps only the newest scheduled backups, never touching ones saved by hand', async () => {
    env = await createTestEnv();
    await inject('PUT', '/api/settings', { backupKeep: 2 });
    const dir = path.join(env.dir, 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const old = (n: string, daysAgo: number) => {
      const p = path.join(dir, n);
      fs.writeFileSync(p, 'x');
      const t = new Date(Date.now() - daysAgo * 86_400_000);
      fs.utimesSync(p, t, t);
    };
    old('opex-backup-20260101-033000-scheduled.tar', 30);
    old('opex-backup-20260108-033000-scheduled.tar', 23);
    old('opex-backup-20260102-120000.tar', 29);
    await env.ctx.backups.create('scheduled');
    const names = env.ctx.backups.list().map((f) => f.name);
    expect(names).toHaveLength(3);
    expect(names).toContain('opex-backup-20260108-033000-scheduled.tar');
    expect(names).toContain('opex-backup-20260102-120000.tar');
    expect(names).not.toContain('opex-backup-20260101-033000-scheduled.tar');
  });

  it('runs the schedule once per slot', async () => {
    env = await createTestEnv();
    // A few minutes ago, so the slot has just passed.
    const t = new Date(Date.now() - 5 * 60_000);
    const backupTime = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
    const put = await inject('PUT', '/api/settings', { backupSchedule: 'daily', backupTime, dbUpkeep: false });
    expect(put.statusCode, put.body).toBe(200);
    await env.ctx.backups.tick();
    await env.ctx.backups.tick();
    expect(env.ctx.backups.list().filter((f) => f.kind === 'scheduled')).toHaveLength(1);
  });

  it('stages a restore after backing up the current database, and puts it in place on the next start', async () => {
    env = await createTestEnv();
    const saved = (await inject('POST', '/api/admin/backups')).json<BackupFile>();
    // Changes made after the backup are what a restore takes away.
    env.ctx.db.insert(users).values({ username: 'later', passwordHash: 'x', isAdmin: false }).run();

    const res = await inject('POST', `/api/admin/backups/${saved.name}/restore`);
    expect(res.statusCode, res.body).toBe(200);
    const r = res.json<RestoreResult>();
    expect(r.restarting).toBe(false); // tests have nothing to restart them
    expect(r.safetyBackup).toMatch(/-before-restore\.tar$/);
    const dbPath = env.ctx.config.dbPath;
    expect(fs.existsSync(`${dbPath}.restore`)).toBe(true);
    expect((await inject('GET', '/api/admin/backups')).json<BackupsInfo>().restorePending).toBe(true);

    // As on the next start: close, swap, reopen.
    env.ctx.db.$client.close();
    expect(applyStagedRestore(dbPath)).toBe(true);
    const db = new Database(dbPath, { readonly: true });
    expect(db.prepare('select username from users order by id').all()).toEqual([{ username: 'admin' }]);
    db.close();
    const before = new Database(`${dbPath}.before-restore`, { readonly: true });
    expect(before.prepare('select username from users order by id').all()).toEqual([{ username: 'admin' }, { username: 'later' }]);
    before.close();
    // close() closes the client again; reopen so it can.
    (env.ctx.db as unknown as { $client: Database.Database }).$client = new Database(dbPath);
  });

  it('refuses an upload that is not an opex backup', async () => {
    env = await createTestEnv();
    const boundary = '----opex';
    const body = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="x.tar"\r\nContent-Type: application/x-tar\r\n\r\nnot a backup\r\n--${boundary}--\r\n`;
    const res = await env.app.inject({
      method: 'POST',
      url: '/api/admin/backups-restore',
      headers: { cookie: env.cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: body,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('not_a_backup');
    expect(fs.existsSync(`${env.ctx.config.dbPath}.restore`)).toBe(false);
  });

  it('optimises the database and prunes expired sign-ins', async () => {
    env = await createTestEnv();
    const { token } = env.ctx.auth.createSession(env.adminId, 'old phone');
    env.ctx.db.$client.prepare("update auth_sessions set expires_at = '2000-01-01T00:00:00.000Z' where user_agent = 'old phone'").run();
    const res = await inject('POST', '/api/admin/backups/upkeep');
    expect(res.statusCode, res.body).toBe(200);
    const r = res.json<UpkeepResult>();
    expect(r).toMatchObject({ ok: true, integrity: 'ok', error: null });
    expect(r.pruned.sessions).toBe(1);
    expect(token).toBeTruthy();
    expect((await inject('GET', '/api/admin/backups')).json<BackupsInfo>().upkeep.last?.at).toBe(r.at);
  });
});
