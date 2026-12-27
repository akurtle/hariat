import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { EFFORTS } from "./ai/anthropic";
import { PLACES_RADIUS_MAX_M } from "./places/google";

/** Repo-root .env (apps/api/src -> ../../../.env). Real environment variables always win. */
const ROOT_ENV_PATH = fileURLToPath(new URL("../../../.env", import.meta.url));

export function loadDotEnv(path = ROOT_ENV_PATH): void {
  if (existsSync(path)) process.loadEnvFile(path);
}

const positiveInt = z.coerce.number().int().positive();

// Every tunable lives here, documented in .env.example. Defaults are the
// development values; override any of them through the environment.
const EnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    // The address the API listens on: this machine only, unless widened on purpose ("0.0.0.0").
    API_HOST: z.string().min(1).default("127.0.0.1"),
    // The web app's address: the only site whose pages may send writes to the API.
    WEB_ORIGIN: z.url({ protocol: /^https?$/ }).default("http://localhost:5173"),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    DB_POOL_MAX: positiveInt.default(10),
    DB_CONNECT_TIMEOUT_MS: positiveInt.default(3_000),
    DB_IDLE_TIMEOUT_MS: positiveInt.default(30_000),
    DB_STATEMENT_TIMEOUT_MS: positiveInt.default(5_000),
    DB_APPLICATION_NAME: z.string().min(1).default("hariat-api"),

    // Requests per client IP per window on /api/chat (each can spend AI and geocoder quota).
    CHAT_RATE_LIMIT: positiveInt.default(20),
    CHAT_RATE_WINDOW_MS: positiveInt.default(60_000),
    // Requests per client IP per window on /api/places/search (the From/To form searches as you type).
    PLACES_RATE_LIMIT: positiveInt.default(60),
    PLACES_RATE_WINDOW_MS: positiveInt.default(60_000),
    // Requests per client IP per window on /api/plan (each turn can make several model and tool calls).
    PLAN_RATE_LIMIT: positiveInt.default(20),
    PLAN_RATE_WINDOW_MS: positiveInt.default(60_000),
    // Requests per client IP per window on /api/route (each is a billed Routes API call).
    ROUTE_RATE_LIMIT: positiveInt.default(30),
    ROUTE_RATE_WINDOW_MS: positiveInt.default(60_000),
    // Requests per client IP per window on /api/trips (cheap database reads and writes), and
    // again, counted apart, on confirming or rejecting a proposed trip.
    TRIPS_RATE_LIMIT: positiveInt.default(120),
    TRIPS_RATE_WINDOW_MS: positiveInt.default(60_000),
    // Requests per client IP per window on /api/preferences.
    PREFERENCES_RATE_LIMIT: positiveInt.default(120),
    PREFERENCES_RATE_WINDOW_MS: positiveInt.default(60_000),
    // Newest saved trips the Trips tab lists.
    TRIPS_LIST_LIMIT: positiveInt.default(50),
    // Sign-in and sign-up attempts per client IP per window, and how long a sign-in lasts.
    AUTH_RATE_LIMIT: positiveInt.default(10),
    AUTH_RATE_WINDOW_MS: positiveInt.default(60_000),
    AUTH_SESSION_DAYS: positiveInt.max(365).default(7),
    // "on": a request without a sign-in acts as one shared demo account. Local demos only.
    DEMO_USER: z.enum(["on", "off"]).default("off"),
    // "on": POST /api/sim/disruptions puts a simulated closure (or other disruption) on the map
    // for every trip on this server, always labelled SIMULATED. Demos only: refused in production.
    SIM_DISRUPTIONS: z.enum(["on", "off"]).default("off"),
    // "on": the /traces page can read every planner turn's trace and the saved eval runs.
    // Traces hold no text, places or user, but they aren't one user's either: development only.
    TRACE_VIEWER: z.enum(["on", "off"]).default("off"),
    // Retention: rows past their date are deleted at start-up and every PURGE_INTERVAL_MS (0 = off).
    // Trips carry their own date (90 days from saving, starting or finishing one).
    PURGE_INTERVAL_MS: z.coerce
      .number()
      .int()
      .min(0)
      .default(6 * 60 * 60_000),
    TRACE_RETENTION_DAYS: positiveInt.default(14),
    IDEMPOTENCY_RETENTION_DAYS: positiveInt.default(2),
    // Express "trust proxy": hops of trusted proxies in front of the API (0 = none).
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),

    // "google" uses the Google Routes API (needs GOOGLE_ROUTES_API_KEY); "none" turns routing off.
    ROUTING_PROVIDER: z.enum(["google", "none"]).default("none"),
    // Server-side only. Restrict it to the Routes API in Google Cloud.
    GOOGLE_ROUTES_API_KEY: z.string().optional(),
    ROUTES_URL: z.url().default("https://routes.googleapis.com/directions/v2:computeRoutes"),
    ROUTES_TIMEOUT_MS: positiveInt.default(5_000),
    // Driving only. TRAFFIC_AWARE uses live traffic; it is billed as Compute Routes Pro.
    ROUTES_PREFERENCE: z
      .enum(["TRAFFIC_UNAWARE", "TRAFFIC_AWARE", "TRAFFIC_AWARE_OPTIMAL"])
      .default("TRAFFIC_AWARE"),
    ROUTES_LANGUAGE: z.string().min(2).default("en"),
    ROUTES_UNITS: z.enum(["METRIC", "IMPERIAL"]).default("METRIC"),
    // Route Matrix (same key and API as Routes): travel times between every pair of
    // places, for the trip solver.
    MATRIX_URL: z
      .url()
      .default("https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix"),
    MATRIX_TIMEOUT_MS: positiveInt.default(6_000),

    // Planner place search. "google" uses Places API (New) Text Search, which knows
    // opening hours (Enterprise SKU); "photon" uses the free OpenStreetMap geocoder.
    // The Directions form always uses Photon.
    PLACES_PROVIDER: z.enum(["google", "photon"]).default("photon"),
    // Server-side only; falls back to GOOGLE_ROUTES_API_KEY when unset.
    GOOGLE_PLACES_API_KEY: z.string().optional(),
    PLACES_URL: z.url().default("https://places.googleapis.com/v1/places:searchText"),
    PLACES_TIMEOUT_MS: positiveInt.default(5_000),
    PLACES_RADIUS_M: positiveInt.max(PLACES_RADIUS_MAX_M).default(20_000),

    // Trip solver: the longest wait for a stop to open that still counts as a plan,
    // and how many places it compares for each "a coffee shop" kind of stop.
    PLAN_MAX_WAIT_MINUTES: z.coerce.number().int().min(0).max(240).default(30),
    PLAN_MAX_CANDIDATES: positiveInt.max(5).default(4),

    // "anthropic" uses Claude to read requests (needs ANTHROPIC_API_KEY or `ant auth login`);
    // "ollama" runs the trip planner on a local Ollama model (the chat parser stays basic);
    // "scripted" uses the built-in basic parser.
    MODEL_PROVIDER: z.enum(["anthropic", "ollama", "scripted"]).default("scripted"),
    // Ollama (MODEL_PROVIDER=ollama): where it runs, and a model with tool calling.
    OLLAMA_BASE_URL: z.url().default("http://localhost:11434"),
    OLLAMA_MODEL: z.string().min(1).default("qwen3:8b"),
    // Ollama's "think" flag: unset leaves it to the model; "off" is faster on thinking models.
    OLLAMA_THINK: z.preprocess((v) => (v === "" ? undefined : v), z.enum(["on", "off"]).optional()),
    // Longest the start-up load of the model may take (it can be several GB from disk).
    OLLAMA_WARMUP_TIMEOUT_MS: positiveInt.default(120_000),
    // How long Ollama keeps the model loaded between turns.
    OLLAMA_KEEP_ALIVE: z.string().min(1).default("30m"),
    // Ollama's context window. The planner's prompt and tools alone are about 5,400 tokens,
    // over Ollama's usual 4,096 default, which it truncates silently. More costs memory.
    OLLAMA_NUM_CTX: z.coerce.number().int().min(8_192).default(16_384),
    AI_MODEL: z.string().min(1).default("claude-opus-5-5"),
    AI_EFFORT: z.enum(EFFORTS).default("low"),
    AI_MAX_TOKENS: positiveInt.default(2000),
    // The brief's AI response budget; past this the basic parser answers instead.
    AI_TIMEOUT_MS: positiveInt.default(10_000),

    // AI trip planner. AI_TIMEOUT_MS bounds each model call; these bound the whole turn.
    PLAN_MAX_STEPS: positiveInt.default(8),
    // The brief's 10 s AI budget, for the whole turn: model calls and tool calls together.
    // Past it, the turn falls back to the Directions form.
    PLAN_TURN_DEADLINE_MS: positiveInt.default(10_000),
    // With less of the turn left than this, another model call can't finish (the fastest take
    // over a second), so the turn falls back instead of paying for one.
    PLAN_MIN_MODEL_CALL_MS: positiveInt.default(1_000),
    PLAN_MAX_TOKENS: positiveInt.default(8_000),
    // Model tokens per person per day (UTC; cached prompt tokens aren't counted). 0 = no limit.
    // Past it, requests fall back to the Directions form. Guests are counted by IP, in memory.
    AI_DAILY_TOKENS: z.coerce.number().int().min(0).default(200_000),
    AI_DAILY_TOKENS_GUEST: z.coerce.number().int().min(0).default(50_000),
    // Warm the model at start-up (compiles the tools' grammar, writes the prompt cache) so the
    // first request isn't slow. Optionally again every PLAN_WARMUP_INTERVAL_MS (0 = only at start).
    PLAN_WARMUP: z.enum(["on", "off"]).default("on"),
    PLAN_WARMUP_INTERVAL_MS: z.coerce.number().int().min(0).default(0),
    PLAN_WARMUP_TIMEOUT_MS: positiveInt.default(60_000),
    // Attempts per tool call on a transient failure (timeout, upstream error). 1 = no retry.
    PLAN_TOOL_ATTEMPTS: positiveInt.default(2),
    PLAN_TOOL_RETRY_DELAY_MS: z.coerce.number().int().min(0).default(300),
    // How long a proposed trip waits for the user's confirmation.
    PLAN_PROPOSAL_TTL_MS: positiveInt.default(15 * 60_000),
    // A conversation reuses a route it already computed for this long; then traffic has changed.
    PLAN_ROUTE_MAX_AGE_MS: positiveInt.default(5 * 60_000),
    // The traveller has moved, so routes from their old position are dropped, past this distance.
    PLAN_MIN_MOVE_M: z.coerce.number().min(0).default(50),
    PLAN_SESSION_TTL_MS: positiveInt.default(60 * 60_000),
    PLAN_MAX_SESSIONS: positiveInt.default(500),
    // Fault injection for demos and tests, e.g. "geocode_place:2" fails the first two
    // geocode attempts in each session. Empty in normal use.
    FAULT_INJECT: z
      .string()
      .default("")
      .transform((v, ctx) => {
        const faults: Record<string, number> = {};
        for (const part of v
          .split(",")
          .map((p) => p.trim())
          .filter(Boolean)) {
          const m = /^([a-z_]+):(\d+)$/.exec(part);
          if (!m) {
            ctx.addIssue({ code: "custom", message: `expected tool:count, got "${part}"` });
            return z.NEVER;
          }
          faults[m[1]!] = Number(m[2]);
        }
        return faults;
      }),

    // Photon-compatible geocoder (OpenStreetMap data, no key).
    GEOCODER_URL: z.url().default("https://photon.komoot.io/api/"),
    GEOCODER_USER_AGENT: z.string().min(1).default("hariat-nav-dev"),
    GEOCODER_LANG: z.string().min(2).default("en"),
    GEOCODER_TIMEOUT_MS: positiveInt.default(5_000),
    // Search this far around the map centre before falling back to everywhere.
    SEARCH_RADIUS_KM: positiveInt.default(40),
    // Places within this distance with the same name are treated as one.
    DUPLICATE_RADIUS_M: positiveInt.default(200),
    MAX_SEARCHES: positiveInt.default(3),
    RESULTS_PER_SEARCH: positiveInt.default(5),
  })
  .refine((env) => env.SIM_DISRUPTIONS === "off" || env.NODE_ENV !== "production", {
    path: ["SIM_DISRUPTIONS"],
    message: "must be off in production",
  })
  .refine((env) => env.TRACE_VIEWER === "off" || env.NODE_ENV !== "production", {
    path: ["TRACE_VIEWER"],
    message: "must be off in production",
  })
  .refine((env) => env.ROUTING_PROVIDER !== "google" || !!env.GOOGLE_ROUTES_API_KEY, {
    path: ["GOOGLE_ROUTES_API_KEY"],
    message: "required when ROUTING_PROVIDER=google",
  })
  .refine(
    (env) =>
      env.PLACES_PROVIDER !== "google" ||
      !!(env.GOOGLE_PLACES_API_KEY || env.GOOGLE_ROUTES_API_KEY),
    {
      path: ["GOOGLE_PLACES_API_KEY"],
      message: "required when PLACES_PROVIDER=google (or set GOOGLE_ROUTES_API_KEY)",
    },
  );

export type Config = z.infer<typeof EnvSchema>;

/** Throws with the variable names that failed, never their values. */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const result = EnvSchema.safeParse(env);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`);
    throw new Error(`Invalid environment configuration:\n${issues.join("\n")}`);
  }
  return result.data;
}
