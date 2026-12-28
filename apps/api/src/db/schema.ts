/**
 * PostgreSQL schema (DEVELOPMENT_PLAN §11). Source of truth for migrations: `pnpm db:generate`.
 *
 * Privacy decisions encoded here (documented in docs/SECURITY_PRIVACY.md):
 *  - Trip origins are stored at 3-decimal precision (~100 m): an origin is often the user's home.
 *    Stops are public places, so they keep 5 decimals (~1 m).
 *  - No GPS breadcrumb table: live positions are processed in memory and never persisted.
 *  - Preferences are explicit-only (source = 'explicit' is enforced by a CHECK).
 *  - Traces have no user FK and hold no text, places or coordinates. `user_hash` is reserved
 *    for a salted hash once accounts exist; nothing writes it yet.
 *  - Trips, traces and idempotency keys are deleted on a schedule (src/jobs/purge.ts).
 *  - Every user-owned row cascades on user deletion.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
const tz = (name: string) => timestamp(name, { withTimezone: true });

/** A saved trip is deleted this long after it was saved, started or finished. */
export const TRIP_RETENTION = sql`now() + interval '90 days'`;

const inList = (column: string, values: readonly string[]) =>
  sql.raw(`${column} IN (${values.map((v) => `'${v}'`).join(", ")})`);

export const AGENT_STATES = [
  "IDLE",
  "GATHERING",
  "NEEDS_CLARIFICATION",
  "PLANNING",
  "PROPOSED",
  "CONFIRMED",
  "ACTIVE",
  "MODIFYING",
  "COMPLETED",
  "FALLBACK",
] as const;
export const TRIP_STATUSES = ["planned", "active", "completed", "cancelled"] as const;
export const OBJECTIVES = [
  "fastest",
  "fewest_stops",
  "lowest_fuel",
  "accessible",
  "balanced",
] as const;
export const STOP_ROLES = ["waypoint", "destination"] as const;
export const PENDING_ACTION_TYPES = [
  "create_trip",
  "modify_trip",
  "accept_reroute",
  "save_preference",
] as const;
export const PENDING_STATUSES = ["pending", "confirmed", "rejected", "expired"] as const;
export const DISRUPTION_SOURCES = ["SIMULATED", "PROVIDER", "USER"] as const;
export const DISRUPTION_KINDS = ["closure", "congestion", "weather", "fuel_unavailable"] as const;
export const SEVERITIES = ["low", "medium", "high"] as const;
export const EVAL_MODES = ["replay", "live"] as const;

// ---------------------------------------------------------------- users & auth

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    passwordHash: text("password_hash").notNull(),
    displayName: text("display_name"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("users_email_lower_uq").on(sql`lower(${t.email})`)],
);

export const authSessions = pgTable(
  "auth_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** sha256 of the opaque cookie token; the raw token is never stored. */
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: tz("expires_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("auth_sessions_user_idx").on(t.userId)],
);

/** Model tokens a user has spent, one row per day (UTC): the daily budget (src/ai/budget.ts). */
export const aiUsage = pgTable(
  "ai_usage",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    tokens: integer("tokens").notNull(),
  },
  (t) => [primaryKey({ name: "ai_usage_pk", columns: [t.userId, t.day] })],
);

// ---------------------------------------------------------------- agent (short-lived)

export const agentSessions = pgTable(
  "agent_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    state: text("state").notNull().default("IDLE"),
    /** Short-lived conversation context; never mixed with long-term preferences. */
    context: jsonb("context").notNull().default({}),
    /** place_ref -> resolved provider place. The model may only reference refs in here. */
    placeRegistry: jsonb("place_registry").notNull().default({}),
    expiresAt: tz("expires_at")
      .notNull()
      .default(sql`now() + interval '24 hours'`),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("agent_sessions_user_idx").on(t.userId),
    index("agent_sessions_expires_idx").on(t.expiresAt),
    check("agent_sessions_state_ck", inList("state", AGENT_STATES)),
  ],
);

// ---------------------------------------------------------------- trips

export const trips = pgTable(
  "trips",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("planned"),
    title: text("title"),
    originLabel: text("origin_label"),
    /** ~100 m precision on purpose (see header). */
    originLat: numeric("origin_lat", { precision: 7, scale: 3, mode: "number" }),
    originLng: numeric("origin_lng", { precision: 7, scale: 3, mode: "number" }),
    deadlineAt: tz("deadline_at"),
    objective: text("objective").notNull().default("balanced"),
    currentVersion: integer("current_version").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    completedAt: tz("completed_at"),
    /** Hidden from this moment, and deleted by the next purge (src/jobs/purge.ts). */
    purgeAfter: tz("purge_after").notNull().default(TRIP_RETENTION),
  },
  (t) => [
    index("trips_user_created_idx").on(t.userId, t.createdAt.desc()),
    index("trips_purge_idx").on(t.purgeAfter),
    check("trips_status_ck", inList("status", TRIP_STATUSES)),
    check("trips_objective_ck", inList("objective", OBJECTIVES)),
  ],
);

export const tripStops = pgTable(
  "trip_stops",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tripId: uuid("trip_id")
      .notNull()
      .references(() => trips.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    role: text("role").notNull(),
    category: text("category"),
    provider: text("provider").notNull(),
    providerPlaceId: text("provider_place_id").notNull(),
    name: text("name").notNull(),
    address: text("address"),
    lat: numeric("lat", { precision: 8, scale: 5, mode: "number" }).notNull(),
    lng: numeric("lng", { precision: 8, scale: 5, mode: "number" }).notNull(),
    dwellMin: integer("dwell_min"),
    plannedArrival: tz("planned_arrival"),
    constraints: jsonb("constraints").notNull().default({}),
  },
  (t) => [
    unique("trip_stops_trip_seq_uq").on(t.tripId, t.seq),
    check("trip_stops_role_ck", inList("role", STOP_ROLES)),
    check("trip_stops_seq_ck", sql`${t.seq} >= 0`),
  ],
);

export const tripRevisions = pgTable(
  "trip_revisions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tripId: uuid("trip_id")
      .notNull()
      .references(() => trips.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    plan: jsonb("plan").notNull(),
    reason: text("reason"),
    createdAt: createdAt(),
  },
  (t) => [unique("trip_revisions_trip_version_uq").on(t.tripId, t.version)],
);

// ---------------------------------------------------------------- confirmation & idempotency

export const pendingActions = pgTable(
  "pending_actions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tripId: uuid("trip_id").references(() => trips.id, { onDelete: "cascade" }),
    actionType: text("action_type").notNull(),
    payload: jsonb("payload").notNull(),
    diff: jsonb("diff"),
    status: text("status").notNull().default("pending"),
    expiresAt: tz("expires_at")
      .notNull()
      .default(sql`now() + interval '15 minutes'`),
    resolvedAt: tz("resolved_at"),
    createdAt: createdAt(),
  },
  (t) => [
    index("pending_actions_user_status_idx").on(t.userId, t.status),
    check("pending_actions_type_ck", inList("action_type", PENDING_ACTION_TYPES)),
    check("pending_actions_status_ck", inList("status", PENDING_STATUSES)),
  ],
);

export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    endpoint: text("endpoint").notNull(),
    requestHash: text("request_hash").notNull(),
    response: jsonb("response"),
    statusCode: integer("status_code"),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: "idempotency_keys_pk", columns: [t.userId, t.key] }),
    check("idempotency_keys_key_len_ck", sql`length(${t.key}) BETWEEN 8 AND 255`),
  ],
);

// ---------------------------------------------------------------- preferences (long-term memory)

export const preferences = pgTable(
  "preferences",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    value: jsonb("value").notNull(),
    /** Only explicit, user-confirmed preferences exist. Nothing is inferred. */
    source: text("source").notNull().default("explicit"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    lastUsedAt: tz("last_used_at"),
  },
  (t) => [
    unique("preferences_user_key_uq").on(t.userId, t.key),
    check("preferences_source_ck", sql`${t.source} = 'explicit'`),
  ],
);

/** The traveller's own notes about places, one per place (capability H, DECISIONS 57). */
export const placeNotes = pgTable(
  "place_notes",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The provider's id, as in trip_stops. */
    placeId: text("place_id").notNull(),
    placeName: text("place_name").notNull(),
    text: text("text").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ name: "place_notes_pk", columns: [t.userId, t.placeId] }),
    check("place_notes_text_len_ck", sql`length(${t.text}) BETWEEN 1 AND 300`),
  ],
);

// ---------------------------------------------------------------- disruptions

export const disruptions = pgTable(
  "disruptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").notNull(),
    /** GeoJSON LineString | Polygon. */
    geometry: jsonb("geometry").notNull(),
    severity: text("severity").notNull().default("medium"),
    /** Provenance shown in the UI: verified provider data vs simulated vs user-reported. */
    source: text("source").notNull(),
    description: text("description"),
    activeFrom: tz("active_from").notNull().defaultNow(),
    activeTo: tz("active_to"),
    createdAt: createdAt(),
  },
  (t) => [
    index("disruptions_active_idx").on(t.activeFrom, t.activeTo),
    check("disruptions_kind_ck", inList("kind", DISRUPTION_KINDS)),
    check("disruptions_severity_ck", inList("severity", SEVERITIES)),
    check("disruptions_source_ck", inList("source", DISRUPTION_SOURCES)),
  ],
);

// ---------------------------------------------------------------- observability & evaluation

export const agentTraces = pgTable(
  "agent_traces",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    traceId: uuid("trace_id").notNull(),
    /** Reserved for a salted user hash once accounts exist (never a user FK); unused today. */
    userHash: text("user_hash"),
    sessionId: uuid("session_id"),
    step: integer("step").notNull(),
    kind: text("kind").notNull(),
    toolName: text("tool_name"),
    argsRedacted: jsonb("args_redacted"),
    outcome: text("outcome").notNull(),
    errorCode: text("error_code"),
    latencyMs: integer("latency_ms"),
    tokensIn: integer("tokens_in"),
    tokensOut: integer("tokens_out"),
    costUsd: numeric("cost_usd", { precision: 10, scale: 6, mode: "number" }),
    model: text("model"),
    promptVersion: text("prompt_version"),
    createdAt: createdAt(),
  },
  (t) => [
    index("agent_traces_trace_idx").on(t.traceId),
    index("agent_traces_created_idx").on(t.createdAt),
  ],
);

export const evalRuns = pgTable(
  "eval_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    gitSha: text("git_sha"),
    mode: text("mode").notNull(),
    model: text("model"),
    promptVersion: text("prompt_version"),
    startedAt: tz("started_at").notNull().defaultNow(),
    finishedAt: tz("finished_at"),
    summary: jsonb("summary"),
  },
  () => [check("eval_runs_mode_ck", inList("mode", EVAL_MODES))],
);

export const evalEvents = pgTable(
  "eval_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => evalRuns.id, { onDelete: "cascade" }),
    caseId: text("case_id").notNull(),
    passed: boolean("passed").notNull(),
    expected: jsonb("expected"),
    actual: jsonb("actual"),
    metrics: jsonb("metrics"),
    createdAt: createdAt(),
  },
  (t) => [index("eval_events_run_idx").on(t.runId)],
);
