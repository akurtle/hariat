import { createDbUsageStore, createTokenBudget } from "./ai/budget";
import { createApp } from "./app";
import { createAuth, type User } from "./auth/service";
import { createDbAuthStore } from "./auth/store";
import { createGeocoder } from "./chat/geocode";
import { basicParse, createAiParser, type Parser } from "./chat/parse";
import { createChatHandler } from "./chat/service";
import { createDbTraceSink } from "./chat/trace";
import { loadConfig, loadDotEnv } from "./config";
import { createDb } from "./db/client";
import { DEMO_USER_EMAIL, ensureDemoUserId } from "./db/demoUser";
import { createDbDisruptionStore } from "./disruptions/store";
import { createRouteWatch } from "./disruptions/watch";
import { createDbInspectStore } from "./inspect/store";
import { purgeExpired, schedulePurge } from "./jobs/purge";
import { createAnthropicModel, warmUpModel } from "./planner/model";
import { createDbPlaceNoteStore } from "./notes/store";
import { createDbPreferenceStore } from "./preferences/store";
import { createOllamaModel, warmUpOllama, type OllamaModelOptions } from "./planner/ollama";
import { plannerOptions } from "./planner/options";
import { PLANNER_SYSTEM } from "./planner/prompt";
import { TOOL_DEFINITIONS } from "./planner/tools";
import { createPlanner } from "./planner/service";
import { SessionStore } from "./planner/session";
import {
  createDbConfirmationLookup,
  createDbPlannerTraceSink,
  createDbRunningTrips,
  createDbTripSaver,
} from "./planner/store";
import { createDbTripStore } from "./trips/store";
import { createGooglePlaces } from "./places/google";
import { withAlternatives } from "./routing/alternatives";
import { createGoogleRouter } from "./routing/google";
import { createGoogleMatrix } from "./routing/matrix";

loadDotEnv();
const config = loadConfig();
const database = createDb({
  connectionString: config.DATABASE_URL,
  poolMax: config.DB_POOL_MAX,
  connectTimeoutMs: config.DB_CONNECT_TIMEOUT_MS,
  idleTimeoutMs: config.DB_IDLE_TIMEOUT_MS,
  statementTimeoutMs: config.DB_STATEMENT_TIMEOUT_MS,
  applicationName: config.DB_APPLICATION_NAME,
});

const limits = { maxSearches: config.MAX_SEARCHES };
const parse: Parser =
  config.MODEL_PROVIDER === "anthropic"
    ? createAiParser({
        ...limits,
        model: config.AI_MODEL,
        effort: config.AI_EFFORT,
        maxTokens: config.AI_MAX_TOKENS,
        timeoutMs: config.AI_TIMEOUT_MS,
      })
    : async (message) => basicParse(message, limits, "not_configured");

const geocode = createGeocoder({
  url: config.GEOCODER_URL,
  userAgent: config.GEOCODER_USER_AGENT,
  lang: config.GEOCODER_LANG,
  timeoutMs: config.GEOCODER_TIMEOUT_MS,
  radiusKm: config.SEARCH_RADIUS_KM,
  duplicateRadiusM: config.DUPLICATE_RADIUS_M,
  limit: config.RESULTS_PER_SEARCH,
});

// Asked for alternatives, the router compares them with the recommended route (DECISIONS 43).
const googleRouter =
  config.ROUTING_PROVIDER === "google"
    ? createGoogleRouter({
        url: config.ROUTES_URL,
        apiKey: config.GOOGLE_ROUTES_API_KEY!,
        timeoutMs: config.ROUTES_TIMEOUT_MS,
        preference: config.ROUTES_PREFERENCE,
        languageCode: config.ROUTES_LANGUAGE,
        units: config.ROUTES_UNITS,
      })
    : undefined;
const route = googleRouter && withAlternatives(googleRouter);

const disruptions = createDbDisruptionStore(database.db);
if (config.SIM_DISRUPTIONS === "on") {
  console.warn("SIM_DISRUPTIONS is on: signed-in users can put simulated closures on every trip");
}

if (config.TRACE_VIEWER === "on") {
  console.warn("TRACE_VIEWER is on: anyone who can reach this API can read planner traces");
}

// Matrix calls use the Routes key: same API, same Google Cloud project.
const matrix =
  config.ROUTING_PROVIDER === "google"
    ? createGoogleMatrix({
        url: config.MATRIX_URL,
        apiKey: config.GOOGLE_ROUTES_API_KEY!,
        timeoutMs: config.MATRIX_TIMEOUT_MS,
        preference: config.ROUTES_PREFERENCE,
      })
    : undefined;

// The planner searches Google Places when configured (it knows opening hours);
// the Directions form keeps the free geocoder.
const plannerPlaces =
  config.PLACES_PROVIDER === "google"
    ? createGooglePlaces({
        url: config.PLACES_URL,
        apiKey: (config.GOOGLE_PLACES_API_KEY || config.GOOGLE_ROUTES_API_KEY)!,
        timeoutMs: config.PLACES_TIMEOUT_MS,
        radiusM: config.PLACES_RADIUS_M,
        limit: config.RESULTS_PER_SEARCH,
        languageCode: config.GEOCODER_LANG,
      })
    : geocode;

const ollama: OllamaModelOptions = {
  baseUrl: config.OLLAMA_BASE_URL,
  model: config.OLLAMA_MODEL,
  maxTokens: config.PLAN_MAX_TOKENS,
  keepAlive: config.OLLAMA_KEEP_ALIVE,
  numCtx: config.OLLAMA_NUM_CTX,
  ...(config.OLLAMA_THINK && { think: config.OLLAMA_THINK === "on" }),
};

const preferences = (userId: string) => createDbPreferenceStore(database.db, userId);
const placeNotes = (userId: string) => createDbPlaceNoteStore(database.db, userId);
const sessionMs = config.AUTH_SESSION_DAYS * 24 * 60 * 60_000;

/** The shared account, looked up once (DEMO_USER=on). */
let demoId: Promise<string> | undefined;
async function demoUser(): Promise<User> {
  demoId ??= ensureDemoUserId(database.db).catch((err: unknown) => {
    demoId = undefined; // try again next time
    throw err;
  });
  return { id: await demoId, email: DEMO_USER_EMAIL, demo: true };
}
if (config.DEMO_USER === "on") {
  console.warn("DEMO_USER is on: anyone who can reach this API shares one account");
}

const budget = createTokenBudget({
  perUser: config.AI_DAILY_TOKENS,
  perGuest: config.AI_DAILY_TOKENS_GUEST,
  store: createDbUsageStore(database.db),
});

const planner = createPlanner({
  budget,
  model:
    config.MODEL_PROVIDER === "anthropic"
      ? createAnthropicModel({
          model: config.AI_MODEL,
          effort: config.AI_EFFORT,
          maxTokens: config.PLAN_MAX_TOKENS,
        })
      : config.MODEL_PROVIDER === "ollama"
        ? createOllamaModel(ollama)
        : undefined,
  plannedBy:
    config.MODEL_PROVIDER === "ollama"
      ? `Ollama (${config.OLLAMA_MODEL})`
      : config.MODEL_PROVIDER === "anthropic"
        ? "Claude"
        : undefined,
  nudgeUnfinished: config.MODEL_PROVIDER === "ollama",
  loadPreferences: async (userId) => (userId ? preferences(userId).list() : []),
  preferencesUsed: (userId, keys) => preferences(userId).used(keys),
  notesAbout: async (userId, ids) => (userId ? placeNotes(userId).about(ids) : []),
  sessions: new SessionStore({
    ttlMs: config.PLAN_SESSION_TTL_MS,
    maxSessions: config.PLAN_MAX_SESSIONS,
  }),
  geocode: plannerPlaces,
  route,
  matrix,
  saveTrip: createDbTripSaver(database.db),
  loadRunningTrip: createDbRunningTrips(database.db),
  findConfirmation: createDbConfirmationLookup(database.db),
  trace: createDbPlannerTraceSink(database.db),
  options: plannerOptions(config),
});
if (Object.keys(config.FAULT_INJECT).length > 0) {
  console.warn(`FAULT_INJECT is on: ${JSON.stringify(config.FAULT_INJECT)}`);
}

const app = createApp({
  db: database,
  chat: createChatHandler({
    parse,
    geocode,
    budget: { tokens: budget, overBudget: async (m) => basicParse(m, limits, "budget") },
    trace: createDbTraceSink(database.db),
  }),
  chatRateLimit: { windowMs: config.CHAT_RATE_WINDOW_MS, limit: config.CHAT_RATE_LIMIT },
  geocode,
  planner,
  planRateLimit: { windowMs: config.PLAN_RATE_WINDOW_MS, limit: config.PLAN_RATE_LIMIT },
  placesRateLimit: { windowMs: config.PLACES_RATE_WINDOW_MS, limit: config.PLACES_RATE_LIMIT },
  route,
  routeRateLimit: { windowMs: config.ROUTE_RATE_WINDOW_MS, limit: config.ROUTE_RATE_LIMIT },
  ...(googleRouter && { watch: createRouteWatch({ router: googleRouter, store: disruptions }) }),
  ...(config.SIM_DISRUPTIONS === "on" && { simulate: disruptions }),
  ...(config.TRACE_VIEWER === "on" && { inspect: createDbInspectStore(database.db) }),
  auth: createAuth(createDbAuthStore(database.db), { sessionMs }),
  authRateLimit: { windowMs: config.AUTH_RATE_WINDOW_MS, limit: config.AUTH_RATE_LIMIT },
  sessionMs,
  ...(config.DEMO_USER === "on" && { demoUser }),
  trips: (userId) => createDbTripStore(database.db, userId, { listLimit: config.TRIPS_LIST_LIMIT }),
  tripsRateLimit: { windowMs: config.TRIPS_RATE_WINDOW_MS, limit: config.TRIPS_RATE_LIMIT },
  preferences,
  placeNotes,
  preferencesRateLimit: {
    windowMs: config.PREFERENCES_RATE_WINDOW_MS,
    limit: config.PREFERENCES_RATE_LIMIT,
  },
  webOrigin: config.WEB_ORIGIN,
  trustProxy: config.TRUST_PROXY_HOPS,
});

const server = app.listen(config.API_PORT, config.API_HOST, (err?: Error) => {
  // Express 5 reports a failed listen here (the port is taken), not as a thrown error.
  if (err) {
    console.error(`api can't listen on ${config.API_HOST}:${config.API_PORT}: ${err.message}`);
    process.exit(1);
  }
  const parser = config.MODEL_PROVIDER === "anthropic" ? config.AI_MODEL : "basic";
  const plannerModel =
    config.MODEL_PROVIDER === "anthropic"
      ? config.AI_MODEL
      : config.MODEL_PROVIDER === "ollama"
        ? `ollama ${config.OLLAMA_MODEL}`
        : "none";
  console.log(
    `api listening on ${config.API_HOST}:${config.API_PORT} (${config.NODE_ENV}, parser: ${parser}, planner: ${plannerModel}, routing: ${config.ROUTING_PROVIDER}, planner places: ${config.PLACES_PROVIDER})`,
  );
});

// Warm the planner model in the background: the API answers requests meanwhile, and a
// failed warm-up only means the first request is slow, so it just logs.
let warmTimer: NodeJS.Timeout | undefined;
if (config.MODEL_PROVIDER === "anthropic" && config.PLAN_WARMUP === "on") {
  const warm = () =>
    warmUpModel(
      { model: config.AI_MODEL, effort: config.AI_EFFORT, maxTokens: config.PLAN_MAX_TOKENS },
      PLANNER_SYSTEM,
      TOOL_DEFINITIONS,
      config.PLAN_WARMUP_TIMEOUT_MS,
    ).then(
      (r) =>
        console.log(
          `planner warm-up done in ${r.ms} ms (cache write ${r.cacheWriteTokens}, read ${r.cacheReadTokens} tokens)`,
        ),
      (err: unknown) => console.warn(`planner warm-up failed (${(err as Error).name})`),
    );
  void warm();
  if (config.PLAN_WARMUP_INTERVAL_MS > 0) {
    warmTimer = setInterval(() => void warm(), config.PLAN_WARMUP_INTERVAL_MS);
    warmTimer.unref();
  }
}

// A local model loads from disk on its first call, which can take longer than a whole turn,
// so load it at start-up.
if (config.MODEL_PROVIDER === "ollama" && config.PLAN_WARMUP === "on") {
  warmUpOllama(ollama, config.OLLAMA_WARMUP_TIMEOUT_MS).then(
    (r) => console.log(`planner model ${config.OLLAMA_MODEL} loaded in Ollama in ${r.ms} ms`),
    (err: unknown) =>
      console.warn(
        `planner warm-up failed: ${err instanceof Error ? err.message : "unknown error"}`,
      ),
  );
}

const stopPurge = schedulePurge({
  intervalMs: config.PURGE_INTERVAL_MS,
  run: () =>
    purgeExpired(database.db, {
      traceDays: config.TRACE_RETENTION_DAYS,
      idempotencyDays: config.IDEMPOTENCY_RETENTION_DAYS,
    }),
});

async function shutdown() {
  stopPurge();
  clearInterval(warmTimer);
  server.close();
  await database.close();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
