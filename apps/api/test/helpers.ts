import { loadConfig, type Config } from "../src/config";
import { createLogger } from "../src/observability/logger";

export const TEST_ENV = {
  NODE_ENV: "test",
  DATABASE_URL: "postgres://user:pass@localhost:5432/test",
  SESSION_SECRET: "test-secret-test-secret-test-secret-0000",
  WEB_ORIGIN: "http://localhost:5173",
} as const;

export function testConfig(overrides: Record<string, string | undefined> = {}): Config {
  return loadConfig({ ...TEST_ENV, ...overrides });
}

export function testLogger(config = testConfig()) {
  return createLogger(config);
}
