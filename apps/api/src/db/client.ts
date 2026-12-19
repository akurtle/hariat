import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

export type Db = NodePgDatabase<typeof schema>;

export interface Database {
  db: Db;
  ping(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Connection pool for the API. Use DATABASE_URL (the least-privilege `hariat_app` role):
 * the running app can read/write rows but cannot change the schema.
 */
export interface DbOptions {
  connectionString: string;
  poolMax: number;
  connectTimeoutMs: number;
  idleTimeoutMs: number;
  /** Bound every query so a slow statement can't hold a request forever. */
  statementTimeoutMs: number;
  applicationName: string;
}

export function createDb(opts: DbOptions): Database {
  const pool = new pg.Pool({
    connectionString: opts.connectionString,
    max: opts.poolMax,
    connectionTimeoutMillis: opts.connectTimeoutMs,
    idleTimeoutMillis: opts.idleTimeoutMs,
    statement_timeout: opts.statementTimeoutMs,
    application_name: opts.applicationName,
  });
  const db = drizzle(pool, { schema });

  return {
    db,
    ping: async () => {
      await db.execute(sql`select 1`);
    },
    close: () => pool.end(),
  };
}
