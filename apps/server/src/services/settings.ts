import { eq } from 'drizzle-orm';
import { DEFAULT_SETTINGS, serverSettingsSchema, type ServerSettings } from '@opex/shared';
import type { DB } from '../db';
import { settings } from '../db/schema';

const SERVER_KEY = 'server';
const TMDB_KEY = 'tmdb_api_key';
const SETUP_KEY = 'setup_complete';

/** Typed access to the settings table with an in-memory cache. */
export class SettingsService {
  private cache: ServerSettings | null = null;
  constructor(
    private readonly db: DB,
    private readonly envTmdbKey: string | null,
  ) {}

  private raw<T>(key: string): T | undefined {
    const row = this.db.select().from(settings).where(eq(settings.key, key)).get();
    return row?.value as T | undefined;
  }
  private put(key: string, value: unknown): void {
    this.db
      .insert(settings)
      .values({ key, value: value as object })
      .onConflictDoUpdate({ target: settings.key, set: { value: value as object } })
      .run();
  }

  get(): ServerSettings {
    if (!this.cache) {
      const stored = this.raw<Partial<ServerSettings>>(SERVER_KEY) ?? {};
      this.cache = serverSettingsSchema.parse({ ...DEFAULT_SETTINGS, ...stored });
    }
    return this.cache;
  }

  update(patch: Partial<ServerSettings>): ServerSettings {
    const next = serverSettingsSchema.parse({ ...this.get(), ...patch });
    this.put(SERVER_KEY, next);
    this.cache = next;
    return next;
  }

  tmdbKey(): string | null {
    return this.raw<string>(TMDB_KEY) || this.envTmdbKey || null;
  }
  setTmdbKey(key: string | null): void {
    this.put(TMDB_KEY, key ?? '');
  }

  setupComplete(): boolean {
    return this.raw<boolean>(SETUP_KEY) === true;
  }
  setSetupComplete(v: boolean): void {
    this.put(SETUP_KEY, v);
  }

  getValue<T>(key: string): T | undefined {
    return this.raw<T>(key);
  }
  setValue(key: string, value: unknown): void {
    this.put(key, value);
  }
}
