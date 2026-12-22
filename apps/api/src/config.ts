import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";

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
    // Requests per client IP per window on /api/route (each is a billed Routes API call).
    ROUTE_RATE_LIMIT: positiveInt.default(30),
    ROUTE_RATE_WINDOW_MS: positiveInt.default(60_000),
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

    // "anthropic" uses Claude to read requests (needs ANTHROPIC_API_KEY or `ant auth login`);
    // "scripted" uses the built-in basic parser.
    MODEL_PROVIDER: z.enum(["anthropic", "scripted"]).default("scripted"),
    AI_MODEL: z.string().min(1).default("claude-opus-5-5"),
    AI_EFFORT: z.enum(["low", "medium", "high", "xhigh", "max"]).default("low"),
    AI_MAX_TOKENS: positiveInt.default(2000),
    // The brief's AI response budget; past this the basic parser answers instead.
    AI_TIMEOUT_MS: positiveInt.default(10_000),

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
  .refine((env) => env.ROUTING_PROVIDER !== "google" || !!env.GOOGLE_ROUTES_API_KEY, {
    path: ["GOOGLE_ROUTES_API_KEY"],
    message: "required when ROUTING_PROVIDER=google",
  });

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
