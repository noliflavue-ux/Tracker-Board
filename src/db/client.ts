import fs from 'fs';
import path from 'path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzlePg, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { drizzle as drizzlePglite, type PgliteDatabase } from 'drizzle-orm/pglite';
import { Pool, type QueryResult } from 'pg';
import * as schema from './schema';

export type HermesDbDriver = 'postgresql' | 'pglite_dev';

export interface SqlExecutor {
  query<T = Record<string, unknown>>(sqlText: string, params?: unknown[]): Promise<{ rows: T[]; rowCount: number }>;
  exec(sqlText: string): Promise<void>;
  transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export interface HermesDatabaseHandle {
  driver: HermesDbDriver;
  isProductionDatabase: boolean;
  label: string;
  endpointDisplay: string;
  drizzle: NodePgDatabase<typeof schema> | PgliteDatabase<typeof schema>;
  sql: SqlExecutor;
  close(): Promise<void>;
}

export interface CreateDatabaseOptions {
  databaseUrl?: string;
  pgliteDataDir?: string;
  nodeEnv?: string;
  allowDevFallback?: boolean;
}

class PgPoolExecutor implements SqlExecutor {
  constructor(private readonly pool: Pool) {}

  async query<T = Record<string, unknown>>(sqlText: string, params: unknown[] = []): Promise<{ rows: T[]; rowCount: number }> {
    const res: QueryResult = await this.pool.query(sqlText, params);
    return { rows: res.rows as T[], rowCount: res.rowCount ?? res.rows.length };
  }

  async exec(sqlText: string): Promise<void> {
    await this.pool.query(sqlText);
  }

  async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    const txExec: SqlExecutor = {
      query: async <R = Record<string, unknown>>(sqlText: string, params: unknown[] = []) => {
        const res = await client.query(sqlText, params);
        return { rows: res.rows as R[], rowCount: res.rowCount ?? res.rows.length };
      },
      exec: async (sqlText: string) => {
        await client.query(sqlText);
      },
      transaction: async <R>(nested: (inner: SqlExecutor) => Promise<R>) => nested(txExec),
      close: async () => {},
    };
    try {
      await client.query('BEGIN');
      const result = await fn(txExec);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore rollback error after connection failure
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

class PgliteExecutor implements SqlExecutor {
  private closed = false;
  private txChain: Promise<unknown> = Promise.resolve();

  constructor(private readonly client: PGlite) {}

  private assertOpen(): void {
    if (this.closed) {
      throw new Error('Datenbankverbindung wurde geschlossen (PGlite).');
    }
  }

  async query<T = Record<string, unknown>>(sqlText: string, params: unknown[] = []): Promise<{ rows: T[]; rowCount: number }> {
    this.assertOpen();
    const res = await this.client.query<T>(sqlText, params);
    return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
  }

  async exec(sqlText: string): Promise<void> {
    this.assertOpen();
    await this.client.exec(sqlText);
  }

  async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    this.assertOpen();
    // Serialize top-level transactions on single-connection PGlite
    const run = async (): Promise<T> => {
      this.assertOpen();
      return this.client.transaction(async (pgTx) => {
        const txExec: SqlExecutor = {
          query: async <R = Record<string, unknown>>(sqlText: string, params: unknown[] = []) => {
            this.assertOpen();
            const res = await pgTx.query<R>(sqlText, params);
            return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
          },
          exec: async (sqlText: string) => {
            this.assertOpen();
            await pgTx.exec(sqlText);
          },
          transaction: async <R>(nested: (inner: SqlExecutor) => Promise<R>) => nested(txExec),
          close: async () => {},
        };
        return fn(txExec);
      });
    };

    const next = this.txChain.then(run, run);
    this.txChain = next.catch(() => {});
    return next;
  }

  async close(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      await this.client.close();
    }
  }
}

export async function createHermesDatabase(options: CreateDatabaseOptions = {}): Promise<HermesDatabaseHandle> {
  const nodeEnv = options.nodeEnv ?? process.env.NODE_ENV ?? 'development';
  const isProd = nodeEnv === 'production';
  const rawUrl = (options.databaseUrl ?? process.env.DATABASE_URL ?? '').trim();
  const hasRealPostgresUrl =
    rawUrl.length > 0 &&
    (rawUrl.startsWith('postgres://') || rawUrl.startsWith('postgresql://')) &&
    !rawUrl.includes('CHANGE_ME');

  if (hasRealPostgresUrl) {
    const pool = new Pool({
      connectionString: rawUrl,
      max: Number(process.env.PG_POOL_MAX ?? 10),
      connectionTimeoutMillis: Number(process.env.PG_CONNECT_TIMEOUT_MS ?? 8000),
      idleTimeoutMillis: 30_000,
    });
    pool.on('error', (err) => {
      console.error('[Hermes DB] Unerwarteter PostgreSQL-Pool-Fehler:', err.message);
    });

    const sanitizedHost = (() => {
      try {
        const u = new URL(rawUrl);
        return `postgresql://${u.hostname}:${u.port || '5432'}${u.pathname}`;
      } catch {
        return 'postgresql://<configured>';
      }
    })();

    const executor = new PgPoolExecutor(pool);
    return {
      driver: 'postgresql',
      isProductionDatabase: true,
      label: 'PostgreSQL (Produktiv)',
      endpointDisplay: sanitizedHost,
      drizzle: drizzlePg(pool, { schema }),
      sql: executor,
      close: () => executor.close(),
    };
  }

  // STRICT PRODUCTION SAFETY GUARD:
  // Never silently fall back to the development PGlite adapter in production!
  if (isProd && !options.allowDevFallback) {
    throw new Error(
      'KRITISCHER STARTFEHLER: NODE_ENV=production erfordert eine gültige DATABASE_URL (PostgreSQL). ' +
        'Der PGlite-Entwicklungsadapter darf im Produktivbetrieb niemals stillschweigend verwendet werden.'
    );
  }

  const dataDir = options.pgliteDataDir ?? process.env.PGLITE_DATA_DIR ?? path.resolve(process.cwd(), 'data', 'pglite');
  if (dataDir !== 'memory://') {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  const pglite = dataDir === 'memory://' ? new PGlite() : new PGlite(dataDir);
  await pglite.waitReady;

  const executor = new PgliteExecutor(pglite);
  return {
    driver: 'pglite_dev',
    isProductionDatabase: false,
    label: 'PGlite (Entwicklungsadapter – nicht produktiv)',
    endpointDisplay: dataDir === 'memory://' ? 'pglite://memory (Testinstanz)' : `pglite://${path.relative(process.cwd(), dataDir)}`,
    drizzle: drizzlePglite(pglite, { schema }),
    sql: executor,
    close: () => executor.close(),
  };
}

export async function runMigrations(db: HermesDatabaseHandle, migrationsDir = path.resolve(process.cwd(), 'drizzle')): Promise<string[]> {
  await db.sql.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const existingRes = await db.sql.query<{ version: string }>('SELECT version FROM schema_migrations');
  const appliedSet = new Set(existingRes.rows.map((r) => r.version));
  const newlyApplied: string[] = [];

  for (const file of files) {
    const version = file.split('_')[0];
    if (appliedSet.has(version)) continue;

    const sqlContent = fs.readFileSync(path.join(migrationsDir, file), 'utf-8');
    await db.sql.transaction(async (tx) => {
      await tx.exec(sqlContent);
      await tx.query('INSERT INTO schema_migrations (version, name) VALUES ($1, $2) ON CONFLICT (version) DO NOTHING', [
        version,
        file,
      ]);
    });
    newlyApplied.push(file);
  }

  return newlyApplied;
}

export async function verifyDatabaseConnection(db: HermesDatabaseHandle): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  const start = Date.now();
  try {
    await db.sql.query('SELECT 1 AS ok');
    return { ok: true, latencyMs: Date.now() - start };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : 'Datenbank nicht erreichbar',
    };
  }
}
