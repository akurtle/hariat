/**
 * The API's default settings that the architecture page quotes. The browser can't read the
 * server's config, so they're copied here; apps/api/test/architecturePage.test.ts fails if
 * one stops matching apps/api/src/config.ts. A server with its own .env may differ.
 */
export const SERVER_DEFAULTS = {
  PLAN_MAX_STEPS: 8,
  PLAN_TURN_DEADLINE_MS: 10_000,
  PLAN_PROPOSAL_TTL_MS: 900_000,
  PLAN_SESSION_TTL_MS: 3_600_000,
  PLAN_MAX_SESSIONS: 500,
  PLAN_RATE_LIMIT: 20,
  PLACES_RATE_LIMIT: 60,
  ROUTE_RATE_LIMIT: 30,
  TRIPS_RATE_LIMIT: 120,
  DUPLICATE_RADIUS_M: 200,
  PURGE_INTERVAL_MS: 21_600_000,
  TRACE_RETENTION_DAYS: 14,
  IDEMPOTENCY_RETENTION_DAYS: 2,
} as const;
