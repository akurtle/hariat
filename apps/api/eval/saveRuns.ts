// The command behind `pnpm eval:save`.
import { loadConfig, loadDotEnv } from "../src/config";
import { createDb } from "../src/db/client";
import { savedRuns, saveEvalRun } from "./save";

loadDotEnv();
const config = loadConfig();
const database = createDb({
  connectionString: config.DATABASE_URL,
  poolMax: 1,
  connectTimeoutMs: config.DB_CONNECT_TIMEOUT_MS,
  idleTimeoutMs: config.DB_IDLE_TIMEOUT_MS,
  statementTimeoutMs: config.DB_STATEMENT_TIMEOUT_MS,
  applicationName: `${config.DB_APPLICATION_NAME}-eval`,
});
try {
  for (const { file, run } of savedRuns()) {
    const id = await saveEvalRun(database.db, run);
    console.log(id ? `${file}: saved ${run.cases.length} cases` : `${file}: already saved`);
  }
} finally {
  await database.close();
}
