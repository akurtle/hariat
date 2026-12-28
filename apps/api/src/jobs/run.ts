// One purge, by hand: `pnpm db:purge`. The API runs the same one on a timer.
import { loadConfig, loadDotEnv } from "../config";
import { createDb } from "../db/client";
import { purgeExpired } from "./purge";

loadDotEnv();
const config = loadConfig();
const database = createDb({
  connectionString: config.DATABASE_URL,
  poolMax: 1,
  connectTimeoutMs: config.DB_CONNECT_TIMEOUT_MS,
  idleTimeoutMs: config.DB_IDLE_TIMEOUT_MS,
  statementTimeoutMs: config.DB_STATEMENT_TIMEOUT_MS,
  applicationName: `${config.DB_APPLICATION_NAME}-purge`,
});
try {
  const r = await purgeExpired(database.db, {
    traceDays: config.TRACE_RETENTION_DAYS,
    idempotencyDays: config.IDEMPOTENCY_RETENTION_DAYS,
  });
  console.log(
    `deleted ${r.trips} trips, ${r.traces} traces, ${r.idempotencyKeys} idempotency keys, ${r.signIns} old sign-ins, ${r.guests} guests`,
  );
} finally {
  await database.close();
}
