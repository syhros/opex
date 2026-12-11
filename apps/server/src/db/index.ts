import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { ratingAge } from '@opex/shared';
import * as schema from './schema';

export type DB = BetterSQLite3Database<typeof schema> & { $client: Database.Database };

export function migrationsFolder(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    process.env.MIGRATIONS_DIR,
    path.resolve(here, '../drizzle'), // dist/index.js → ../drizzle
    path.resolve(here, '../../drizzle'), // src/db/index.ts → ../../drizzle
    path.resolve(process.cwd(), 'drizzle'),
  ].filter(Boolean) as string[];
  const found = candidates.find((c) => fs.existsSync(path.join(c, 'meta', '_journal.json')));
  if (!found) throw new Error(`migrations folder not found (tried ${candidates.join(', ')})`);
  return found;
}

export function openDb(file: string): DB {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const sqlite = new Database(file);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('synchronous = NORMAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');
  sqlite.pragma('temp_store = MEMORY');
  // Age ratings as ages, for per-user limits in SQL (see access/viewer.ts).
  sqlite.function('opex_rating_age', { deterministic: true }, (cert: unknown) => ratingAge(typeof cert === 'string' ? cert : null));
  const db = drizzle(sqlite, { schema }) as DB;
  migrate(db, { migrationsFolder: migrationsFolder() });
  return db;
}

/** When this opex's newest migration was written (a backup with a later one is from a newer opex). */
export function latestMigrationAt(): number | null {
  try {
    const journal = JSON.parse(fs.readFileSync(path.join(migrationsFolder(), 'meta', '_journal.json'), 'utf8')) as { entries: { when: number }[] };
    return Math.max(...journal.entries.map((e) => e.when));
  } catch {
    return null;
  }
}

export { schema };
