import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig, serverPackageVersion } from '../src/config';

describe('server version', () => {
  it('comes from the server package.json unless OPEX_VERSION overrides it', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')) as { version: string };
    expect(serverPackageVersion()).toBe(pkg.version);
    const saved = process.env.OPEX_VERSION;
    delete process.env.OPEX_VERSION;
    try {
      expect(loadConfig().version).toBe(pkg.version);
      process.env.OPEX_VERSION = '9.9.9-test';
      expect(loadConfig().version).toBe('9.9.9-test');
    } finally {
      if (saved === undefined) delete process.env.OPEX_VERSION;
      else process.env.OPEX_VERSION = saved;
    }
  });

  it('matches the release version in the root package.json', () => {
    const root = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'package.json'), 'utf8')) as { version: string };
    expect(serverPackageVersion()).toBe(root.version);
  });
});
