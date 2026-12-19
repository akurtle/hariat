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
export function createDb(connectionString: string): Database {
  const pool = new pg.Pool({
    connectionString,
    max: 10,
    connectionTimeoutMillis: 3_000,
    idleTimeoutMillis: 30_000,
    // Bound every query so a slow statement can't hold a request forever.
    statement_timeout: 5_000,
    application_name: "hariat-api",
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
