// What the architecture page draws: every part of the running system, how the
// parts connect, and what happens, step by step, in each user flow. Keep it in
// step with the code and with docs/ARCHITECTURE.md (the long-form version).

import { ROUTE_LIMITS } from "@hariat/shared";
import { config } from "@/config/env";
import { ACCURACY_FACTOR } from "@/features/trips/offRoute";
import { SERVER_DEFAULTS } from "./serverDefaults";

/** The settings the page quotes, in the units it quotes them in. */
export const SERVER = {
  steps: SERVER_DEFAULTS.PLAN_MAX_STEPS,
  turnS: SERVER_DEFAULTS.PLAN_TURN_DEADLINE_MS / 1000,
  proposalMin: SERVER_DEFAULTS.PLAN_PROPOSAL_TTL_MS / 60_000,
  sessionH: SERVER_DEFAULTS.PLAN_SESSION_TTL_MS / 3_600_000,
  sessions: SERVER_DEFAULTS.PLAN_MAX_SESSIONS,
  plansPerMin: SERVER_DEFAULTS.PLAN_RATE_LIMIT,
  searchesPerMin: SERVER_DEFAULTS.PLACES_RATE_LIMIT,
  routesPerMin: SERVER_DEFAULTS.ROUTE_RATE_LIMIT,
  tripCallsPerMin: SERVER_DEFAULTS.TRIPS_RATE_LIMIT,
  duplicateM: SERVER_DEFAULTS.DUPLICATE_RADIUS_M,
  purgeH: SERVER_DEFAULTS.PURGE_INTERVAL_MS / 3_600_000,
  traceDays: SERVER_DEFAULTS.TRACE_RETENTION_DAYS,
  keyDays: SERVER_DEFAULTS.IDEMPOTENCY_RETENTION_DAYS,
};
export const TRIP = {
  arriveM: config.trips.arriveRadiusM,
  rerouteS: config.trips.rerouteMs / 1000,
  offRouteM: config.trips.offRoute.thresholdM,
  fixes: config.trips.offRoute.fixes,
  minGapS: config.trips.offRoute.minGapMs / 1000,
};

export type LaneId = "browser" | "api" | "outside" | "database";
/** Who a step belongs to in the step-by-step lanes: one per process or company. */
export type ActorId = "browser" | "api" | "claude" | "google" | "osm" | "postgres";

export interface Lane {
  id: LaneId;
  label: string;
  sub: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ArchNode {
  id: string;
  label: string;
  sub: string;
  lane: LaneId;
  actor: ActorId;
  /** A box drawn inside another (the planner's parts). */
  parent?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** What it does, in a sentence or three. */
  what: string;
  /** Where it lives in the repo. */
  where: string[];
}

export interface ArchEdge {
  id: string;
  from: string;
  to: string;
  label: string;
  /** Background work: nobody waits for it (fire-and-forget, warm-up). */
  background?: boolean;
  /** Drawn over the top of the diagram instead of across it. */
  overTop?: boolean;
}

export interface FlowStep {
  from: string;
  /** Same as `from` for work done in one place. */
  to: string;
  text: string;
  detail?: string;
  /** Nobody waits for it: a streamed event or a fire-and-forget write. */
  async?: boolean;
  /** Happens at the same time as the step before it. */
  with?: boolean;
}

export interface Flow {
  id: string;
  title: string;
  summary: string;
  steps: FlowStep[];
}

export const VIEW = { w: 960, h: 840 } as const;

export const LANES: Lane[] = [
  { id: "browser", label: "Browser", sub: "untrusted", x: 16, y: 22, w: 224, h: 806 },
  { id: "api", label: "API server", sub: "Express 5 · trusted", x: 256, y: 22, w: 424, h: 806 },
  {
    id: "outside",
    label: "Outside services",
    sub: "paid or free APIs",
    x: 696,
    y: 22,
    w: 248,
    h: 534,
  },
  {
    id: "database",
    label: "Database",
    sub: "Docker · Postgres 16",
    x: 696,
    y: 572,
    w: 248,
    h: 256,
  },
];

export const ACTORS: { id: ActorId; label: string }[] = [
  { id: "browser", label: "Browser" },
  { id: "api", label: "API" },
  { id: "claude", label: "Claude" },
  { id: "google", label: "Google" },
  { id: "osm", label: "OSM" },
  { id: "postgres", label: "Postgres" },
];

const B = { x: 32, w: 192 };
const API = { x: 322, w: 342 };
const OUT = { x: 712, w: 216, h: 56 };
const CHIP = { left: 336, right: 498, w: 152, h: 60 };

export const NODES: ArchNode[] = [
  // Browser
  {
    id: "map",
    label: "MapLibre map",
    sub: "pins, route line, your dot",
    lane: "browser",
    actor: "browser",
    ...B,
    y: 84,
    h: 60,
    what: "Draws the map from vector tiles, the lettered pins and the route line. Tiles come straight from OpenFreeMap; they never pass through the API.",
    where: ["apps/web/src/features/map"],
  },
  {
    id: "ui",
    label: "React app",
    sub: "Ask · Directions · Trips · Prefs",
    lane: "browser",
    actor: "browser",
    ...B,
    y: 168,
    h: 228,
    what: "The panel over the map. Ask streams planner turns and shows proposal cards. Messages can be spoken: the browser turns speech into text and reads answers out. Directions is the form that works without AI; Trips lists saved trips. Every call goes to /api on the same origin (Vite proxies it in development).",
    where: [
      "apps/web/src/app/App.tsx",
      "apps/web/src/features/chat",
      "apps/web/src/features/directions",
      "apps/web/src/features/trips",
    ],
  },
  {
    id: "geo",
    label: "Geolocation",
    sub: "only after you allow it",
    lane: "browser",
    actor: "browser",
    ...B,
    y: 504,
    h: 60,
    what: "The browser's location API. Asked on a tap, or used silently when permission is already granted and a trip needs a start. Watched continuously only in trip mode, where it also locks typing above 10 km/h.",
    where: ["apps/web/src/features/location"],
  },
  {
    id: "run",
    label: "Trip mode",
    sub: "follows you, re-routes",
    lane: "browser",
    actor: "browser",
    ...B,
    y: 672,
    h: 116,
    what: `Runs while a saved trip is under way: ticks a stop off within ${TRIP.arriveM} m, notices when you leave the route (${TRIP.fixes} fixes in a row over ${TRIP.offRouteM} m from it), and asks for a new route every ${TRIP.rerouteS} s, at each stop, and as soon as you're off route.`,
    where: ["apps/web/src/features/trips/useTripRun.ts", "apps/web/src/features/trips/offRoute.ts"],
  },

  // API
  {
    id: "gate",
    label: "Gatekeeper",
    sub: "same site · rate limit · strict Zod",
    lane: "api",
    actor: "api",
    x: 270,
    y: 84,
    w: 38,
    h: 732,
    what: "Every request passes here first: a check that a write didn't come from another site's page, a per-IP rate limit, a body size cap and a strict Zod schema that rejects unknown fields. Nothing reaches the planner, the database or a paid API without passing.",
    where: ["apps/api/src/app.ts", "packages/shared/src/schemas"],
  },
  {
    id: "boot",
    label: "Start-up",
    sub: "settings checked, DB pool",
    lane: "api",
    actor: "api",
    ...API,
    y: 84,
    h: 60,
    what: "Loads the root .env and checks every setting with Zod; a bad one stops the server and names the variable without printing its value. Picks the providers (Claude, Ollama or scripted; Google or Photon) and opens the database pool.",
    where: ["apps/api/src/server.ts", "apps/api/src/config.ts"],
  },
  {
    id: "warm",
    label: "Warm-up",
    sub: "primes Claude's prompt cache",
    lane: "api",
    actor: "api",
    ...API,
    y: 168,
    h: 60,
    what: "Just after start-up, one small call to Claude with the planner's system prompt and tools, so the first real turn hits a warm cache. It runs in the background and a failure only logs. With Ollama it loads the local model into memory instead. PLAN_WARMUP=off skips it; PLAN_WARMUP_INTERVAL_MS repeats it.",
    where: ["apps/api/src/planner/model.ts"],
  },
  {
    id: "planner",
    label: "Trip planner",
    sub: "POST /api/plan",
    lane: "api",
    actor: "api",
    ...API,
    y: 252,
    h: 286,
    what: `One turn is up to ${SERVER.steps} model calls and their tool calls, ${SERVER.turnS} s in all, streamed to the browser as it goes. It starts by reading the traveller's saved preferences, which go to the model with the message and are checked against the plan afterwards. Their own notes on places come with the search results. Claude proposes; the server checks every tool call and owns the data.`,
    where: ["apps/api/src/planner"],
  },
  {
    id: "plan",
    label: "Plan check",
    sub: "TripDraft rules",
    lane: "api",
    actor: "api",
    parent: "planner",
    x: CHIP.left,
    y: 300,
    w: CHIP.w,
    h: CHIP.h,
    what: "Claude's first call is draft_plan: origin, stops, destination, mode, and constraints marked must or prefer. Zod and the plan rules check it, and every later call must match it slot for slot.",
    where: ["apps/api/src/planner/tools.ts"],
  },
  {
    id: "check",
    label: "Reply check",
    sub: "numbers from tools",
    lane: "api",
    actor: "api",
    parent: "planner",
    x: CHIP.left,
    y: 380,
    w: CHIP.w,
    h: CHIP.h,
    what: "Before a reply goes out, every time, distance, price and percentage in it must match something the traveller or a tool supplied. If one doesn't, the reply is swapped for a safe one.",
    where: ["apps/api/src/planner/grounding.ts"],
  },
  {
    id: "sessions",
    label: "Sessions",
    sub: `in memory · ${SERVER.sessionH} h idle`,
    lane: "api",
    actor: "api",
    parent: "planner",
    x: CHIP.left,
    y: 460,
    w: CHIP.w,
    h: CHIP.h,
    what: `Each conversation's messages, its place registry (p1, p2, here), its plan, cached routes and pending proposals. Kept in memory: at most ${SERVER.sessions}, dropped after ${SERVER.sessionH} h idle, gone on restart.`,
    where: ["apps/api/src/planner/session.ts"],
  },
  {
    id: "loop",
    label: "Tool loop",
    sub: `≤ ${SERVER.steps} model calls · ${SERVER.turnS} s`,
    lane: "api",
    actor: "api",
    parent: "planner",
    x: CHIP.right,
    y: 300,
    w: CHIP.w,
    h: CHIP.h,
    what: "Sends the conversation to Claude, runs the tools it asks for (in parallel), feeds back the results, and stops on a question, a proposal, an infeasible plan, the step limit or the deadline. A failed turn is rolled back.",
    where: ["apps/api/src/planner/service.ts"],
  },
  {
    id: "tools",
    label: "9 tools",
    sub: "allow-listed, refs only",
    lane: "api",
    actor: "api",
    parent: "planner",
    x: CHIP.right,
    y: 380,
    w: CHIP.w,
    h: CHIP.h,
    what: 'draft_plan, geocode_place, search_nearby_places, compute_route, estimate_stop_duration, optimize_trip, ask_clarification, save_trip and offer_preference. Strict arguments, refs instead of coordinates, one retry on a transient failure, typed errors. A stop wanted "on the way" is searched along the route between the trip\'s ends.',
    where: ["apps/api/src/planner/tools.ts"],
  },
  {
    id: "solver",
    label: "Solver",
    sub: "constraints, in code",
    lane: "api",
    actor: "api",
    parent: "planner",
    x: CHIP.right,
    y: 460,
    w: CHIP.w,
    h: CHIP.h,
    what: "optimize_trip: picks the places, optional stops and order that meet every must at the least cost, from Route Matrix times and Google's place data: opening hours, wheelchair-accessible parking, fuel types, EV plugs and price ranges (plus the route's tolls for a budget). It explains the choice, or says why nothing fits and what to relax.",
    where: ["apps/api/src/solver"],
  },
  {
    id: "confirm",
    label: "Confirm",
    sub: "Idempotency-Key · one transaction",
    lane: "api",
    actor: "api",
    ...API,
    y: 570,
    h: 60,
    what: "The only way a trip is saved is the user's Confirm press; the model has no tool for it. It claims the key, then writes the trip, stops, revision and recorded answer in one transaction. A change to a trip under way is written as its next revision. A repeat with the same key gets the same trip back.",
    where: ["apps/api/src/app.ts", "apps/api/src/planner/store.ts"],
  },
  {
    id: "directions",
    label: "Directions",
    sub: "/api/route · /api/places/search",
    lane: "api",
    actor: "api",
    ...API,
    y: 654,
    h: 60,
    what: "The path with no AI: place suggestions from Photon and routes from Google Routes. Trip mode uses /api/route/watch, which also looks for closures and traffic build-up ahead and for a way round them.",
    where: [
      "apps/api/src/app.ts",
      "apps/api/src/chat/geocode.ts",
      "apps/api/src/routing/google.ts",
    ],
  },
  {
    id: "tripsApi",
    label: "Saved trips",
    sub: "/api/trips",
    lane: "api",
    actor: "api",
    ...API,
    y: 738,
    h: 60,
    what: "List, open, rename and delete saved trips. Opening one reads its confirmed plan and refreshes the route with live traffic.",
    where: ["apps/api/src/trips/store.ts", "apps/api/src/app.ts"],
  },

  // Outside services
  {
    id: "tiles",
    label: "OpenFreeMap",
    sub: "map tiles",
    lane: "outside",
    actor: "osm",
    ...OUT,
    y: 84,
    what: "Free OpenStreetMap vector tiles and the map style, no key. The browser fetches them directly, so OpenFreeMap sees the visitor's IP address.",
    where: ["apps/web/src/config/env.ts (VITE_MAP_STYLE_URL)"],
  },
  {
    id: "claude",
    label: "Claude",
    sub: "Anthropic API",
    lane: "outside",
    actor: "claude",
    ...OUT,
    y: 168,
    what: "Claude Opus 5.5 with 9 tool definitions (draft_plan's is strict). It sees place names, addresses and refs, never coordinates, and its output is treated as untrusted. Off (scripted) unless MODEL_PROVIDER=anthropic. MODEL_PROVIDER=ollama runs the same loop on a local Ollama model instead, through an adapter, without strict tools or caching.",
    where: ["apps/api/src/planner/model.ts", "apps/api/src/planner/prompt.ts"],
  },
  {
    id: "gplaces",
    label: "Google Places",
    sub: "if PLACES_PROVIDER=google",
    lane: "outside",
    actor: "google",
    ...OUT,
    y: 252,
    what: "Text search that also returns opening hours, for the planner. Off by default; Photon is used instead.",
    where: ["apps/api/src/places/google.ts"],
  },
  {
    id: "photon",
    label: "Photon",
    sub: "OpenStreetMap search",
    lane: "outside",
    actor: "osm",
    ...OUT,
    y: 336,
    what: "The free geocoder. Directions always uses it, and so does the planner unless Google Places is on. It gets the search text and a box around the rounded map centre.",
    where: ["apps/api/src/chat/geocode.ts"],
  },
  {
    id: "matrix",
    label: "Google Route Matrix",
    sub: "times between candidates",
    lane: "outside",
    actor: "google",
    ...OUT,
    y: 420,
    what: "Travel times between every pair of candidate places, for the solver. Same key and project as Routes.",
    where: ["apps/api/src/routing/matrix.ts"],
  },
  {
    id: "routes",
    label: "Google Routes",
    sub: "computeRoutes",
    lane: "outside",
    actor: "google",
    ...OUT,
    y: 488,
    what: "Distance, duration (with live traffic when driving), legs and the path. The key goes in a header. Used by the planner, Directions, saved trips and trip mode. Off unless ROUTING_PROVIDER=google.",
    where: ["apps/api/src/routing/google.ts"],
  },

  // Database
  {
    id: "db",
    label: "PostgreSQL 16",
    sub: "role hariat_app: rows, not schema",
    lane: "database",
    actor: "postgres",
    x: 712,
    y: 622,
    w: 216,
    h: 190,
    what: `Accounts (users, auth_sessions), saved trips (trips, trip_stops, trip_revisions), preferences, place_notes, idempotency_keys and agent_traces. The API connects as hariat_app, which can change rows but not the schema; migrations run as a separate role. The API deletes trips 90 days after their last use, traces after ${SERVER.traceDays} days. 15 tables, some for later features.`,
    where: ["apps/api/src/db/schema.ts", "apps/api/drizzle", "db/init"],
  },
];

export const EDGES: ArchEdge[] = [
  { id: "ui-gate", from: "ui", to: "gate", label: "fetch /api/… (same origin)" },
  { id: "run-gate", from: "run", to: "gate", label: "POST /api/route/watch from where you are" },
  { id: "gate-planner", from: "gate", to: "planner", label: "POST /api/plan, streamed back" },
  {
    id: "gate-confirm",
    from: "gate",
    to: "confirm",
    label: "POST /api/plan/proposals/:id/confirm",
  },
  {
    id: "gate-directions",
    from: "gate",
    to: "directions",
    label: "POST /api/route, /api/places/search",
  },
  { id: "gate-trips", from: "gate", to: "tripsApi", label: "GET, PATCH, DELETE /api/trips" },
  {
    id: "loop-claude",
    from: "loop",
    to: "claude",
    label: "Conversation and tool results (refs, never coordinates)",
  },
  {
    id: "warm-claude",
    from: "warm",
    to: "claude",
    label: "One warm-up call at start-up",
    background: true,
  },
  { id: "tools-gplaces", from: "tools", to: "gplaces", label: "Place search with opening hours" },
  { id: "tools-photon", from: "tools", to: "photon", label: "Place search (default)" },
  { id: "tools-matrix", from: "tools", to: "matrix", label: "Times between candidates" },
  { id: "tools-routes", from: "tools", to: "routes", label: "Route for the chosen stops" },
  {
    id: "directions-photon",
    from: "directions",
    to: "photon",
    label: "Search near the map centre",
  },
  { id: "directions-routes", from: "directions", to: "routes", label: "computeRoutes" },
  { id: "trips-routes", from: "tripsApi", to: "routes", label: "Fresh route with live traffic" },
  { id: "trips-db", from: "tripsApi", to: "db", label: "Read, rename, delete trips" },
  {
    id: "confirm-db",
    from: "confirm",
    to: "db",
    label: "Claim the key, save the trip (one transaction)",
  },
  { id: "confirm-sessions", from: "confirm", to: "sessions", label: "Find the pending proposal" },
  {
    id: "planner-db",
    from: "planner",
    to: "db",
    label: "agent_traces, fire-and-forget",
    background: true,
  },
  { id: "boot-db", from: "boot", to: "db", label: "Connection pool as hariat_app" },
  {
    id: "boot-warm",
    from: "boot",
    to: "warm",
    label: "Starts the warm-up, doesn't wait",
    background: true,
  },
  { id: "geo-ui", from: "geo", to: "ui", label: "A position, once you allow it" },
  { id: "geo-run", from: "geo", to: "run", label: "watchPosition: a fix every second or so" },
  { id: "ui-map", from: "ui", to: "map", label: "Pins and the route line" },
  {
    id: "map-tiles",
    from: "map",
    to: "tiles",
    label: "Vector tiles and style, straight from the browser",
    overTop: true,
  },
];

export const FLOWS: Flow[] = [
  {
    id: "plan",
    title: "Plan a trip",
    summary: "One message to the planner, from the request to the proposal card.",
    steps: [
      {
        from: "ui",
        to: "gate",
        text: "POST /api/plan",
        detail:
          "The message, the session id, the map centre rounded to 3 decimals (about 110 m), and your position only if you've shared it. It asks for a stream (application/x-ndjson).",
      },
      {
        from: "gate",
        to: "gate",
        text: "Rate limit, size cap, strict Zod",
        detail: `${SERVER.plansPerMin} turns a minute per IP. Unknown fields are rejected before the planner sees anything.`,
      },
      { from: "gate", to: "loop", text: `Start the turn: ${SERVER.turnS} s for all of it` },
      {
        from: "loop",
        to: "sessions",
        text: "Load the session; your position becomes “here”",
        detail:
          "The place registry holds every place by ref. The model only ever sees refs, so it can't invent a place or a coordinate.",
      },
      { from: "loop", to: "ui", text: "Stream: start", async: true, with: true },
      {
        from: "loop",
        to: "claude",
        text: "Prompt, conversation and 9 tool definitions",
        detail:
          "The shared system prompt and tool list are cached (and were warmed at start-up), so turns are faster and cheaper.",
      },
      { from: "claude", to: "loop", text: "draft_plan: a typed TripDraft" },
      {
        from: "loop",
        to: "plan",
        text: "Check the plan and store it",
        detail:
          "Origin, stops, destination, mode and must/prefer constraints. A bad plan becomes a typed error that Claude can fix on its next call.",
      },
      { from: "claude", to: "loop", text: "geocode_place and search_nearby_places, in one batch" },
      {
        from: "tools",
        to: "photon",
        text: "Search every slot at once",
        detail:
          "Google Places instead when PLACES_PROVIDER=google: it returns opening hours too. A stop wanted “on the way” is searched along the route between the two ends (Google Routes gives the path), once those ends are found. A transient failure is retried once.",
      },
      {
        from: "loop",
        to: "ui",
        text: "Stream: a step event as each call starts and ends",
        async: true,
        with: true,
      },
      { from: "tools", to: "sessions", text: "New places get refs p1, p2, …" },
      { from: "loop", to: "claude", text: "Tool results: names, addresses, refs" },
      { from: "claude", to: "loop", text: "optimize_trip" },
      { from: "tools", to: "matrix", text: "Travel times between every candidate" },
      {
        from: "tools",
        to: "solver",
        text: "Pick places, optional stops and order",
        detail:
          "Deterministic code, not the model: it meets every must at the least cost and explains why, or says what to relax.",
      },
      { from: "claude", to: "loop", text: "save_trip, refs in plan order" },
      {
        from: "tools",
        to: "routes",
        text: "Exact route for exactly these stops",
        detail:
          "Reused if this turn already computed it, so the card's numbers always match its stops.",
      },
      {
        from: "tools",
        to: "sessions",
        text: `Pending proposal: ${SERVER.proposalMin} minutes to confirm`,
      },
      {
        from: "loop",
        to: "check",
        text: "Every number in the reply must come from a tool",
      },
      { from: "loop", to: "ui", text: "Stream: done (reply, steps, proposal card)" },
      {
        from: "loop",
        to: "db",
        text: "One agent_traces row per step",
        detail:
          "Fire-and-forget: a slow or down database never holds up the reply. Counts and enums only, no message text.",
        async: true,
        with: true,
      },
    ],
  },
  {
    id: "confirm",
    title: "Confirm a trip",
    summary: "The user's Confirm press is the only thing that saves a trip.",
    steps: [
      {
        from: "ui",
        to: "gate",
        text: "POST /api/plan/proposals/:id/confirm",
        detail: "With an Idempotency-Key header made once per press; a retry sends the same key.",
      },
      {
        from: "gate",
        to: "gate",
        text: "Rate limit, size cap and Zod; the key must be 8–255 safe characters",
      },
      { from: "gate", to: "confirm", text: "Confirm" },
      {
        from: "confirm",
        to: "sessions",
        text: `Find the proposal: still pending, under ${SERVER.proposalMin} minutes old?`,
        detail: "Two presses in flight at once share a single save.",
      },
      {
        from: "confirm",
        to: "db",
        text: "Claim the key, or replay the recorded answer",
        detail:
          "If the key was used before, the recorded trip comes back, even after a restart. Nothing is saved twice.",
      },
      {
        from: "confirm",
        to: "db",
        text: "Trip, stops, revision and recorded answer: one transaction",
        detail:
          "Positions are rounded to 3 decimals before they're stored. The trip belongs to the signed-in user; anyone else is asked to sign in or continue as a guest first.",
      },
      { from: "confirm", to: "ui", text: "{ tripId }: the card becomes a saved trip" },
    ],
  },
  {
    id: "directions",
    title: "Directions form",
    summary: "The path that works with no AI at all.",
    steps: [
      {
        from: "ui",
        to: "gate",
        text: "POST /api/places/search as you type",
        detail: `${config.directions.suggestDelayMs} ms after you stop typing; ${SERVER.searchesPerMin} searches a minute per IP.`,
      },
      { from: "gate", to: "directions", text: "Search" },
      {
        from: "directions",
        to: "photon",
        text: "A box around the map centre, then worldwide",
        detail: `Same-named places within ${SERVER.duplicateM} m are merged into one.`,
      },
      { from: "directions", to: "ui", text: "Suggestions" },
      {
        from: "ui",
        to: "gate",
        text: `POST /api/route: 2–${ROUTE_LIMITS.stopsMax} stops and a mode`,
        detail: `Drive, walk or bicycle. ${SERVER.routesPerMin} routes a minute per IP.`,
      },
      { from: "gate", to: "directions", text: "Route" },
      {
        from: "directions",
        to: "routes",
        text: "computeRoutes, key in a header",
        detail: "Driving times include live traffic.",
      },
      { from: "directions", to: "ui", text: "Distance, time, legs, path, warnings" },
      { from: "ui", to: "map", text: "Draw the route line" },
      {
        from: "map",
        to: "tiles",
        text: "Tiles for wherever the map moves",
        async: true,
        with: true,
      },
    ],
  },
  {
    id: "trips",
    title: "Saved trip and trip mode",
    summary: "Open a saved trip, then let the app follow you through it.",
    steps: [
      { from: "ui", to: "gate", text: "GET /api/trips/:id" },
      { from: "gate", to: "tripsApi", text: "Open the trip" },
      { from: "tripsApi", to: "db", text: "Read its latest confirmed plan" },
      {
        from: "tripsApi",
        to: "routes",
        text: "Refresh the route with live traffic",
        detail: "If routing fails, the saved times show, with a note saying so.",
      },
      {
        from: "tripsApi",
        to: "ui",
        text: "Trip, stops and route",
        detail:
          "From here, Start in Google Maps hands the stops to Maps and Hariat's part ends. Start in the app runs trip mode:",
      },
      {
        from: "geo",
        to: "run",
        text: "watchPosition: a fix every second or so, with its accuracy",
      },
      { from: "run", to: "run", text: `Within ${TRIP.arriveM} m of the next stop? Tick it off` },
      {
        from: "run",
        to: "run",
        text: `${TRIP.fixes} fixes in a row over ${TRIP.offRouteM} m from the line? Off route`,
        detail: `Or ${ACCURACY_FACTOR} × the fix's accuracy if that's wider, so one vague fix isn't a detour.`,
      },
      {
        from: "run",
        to: "gate",
        text: "POST /api/route/watch: from here through the stops left",
        detail: `Every ${TRIP.rerouteS} s, at each stop, and at once when off route (at least ${TRIP.minGapS} s after the last one).`,
      },
      { from: "gate", to: "directions", text: "Route" },
      { from: "directions", to: "routes", text: "computeRoutes" },
      {
        from: "directions",
        to: "run",
        text: "New route, and an alert if something ahead needs one",
        detail:
          "A closure on the line or a jump in traffic. If another route stays clear, the card offers it; the trip changes only when you tap Use this route.",
      },
      { from: "ui", to: "map", text: "New line; the camera follows you" },
    ],
  },
  {
    id: "startup",
    title: "Start-up and housekeeping",
    summary: "What the server does on its own, before and between requests.",
    steps: [
      {
        from: "boot",
        to: "boot",
        text: "Read .env and check every setting with Zod",
        detail: "A bad setting stops start-up and names the variable, never its value.",
      },
      {
        from: "boot",
        to: "db",
        text: "Open the pool as hariat_app",
        detail: "That role can change rows but not the schema.",
      },
      {
        from: "boot",
        to: "db",
        text: "Delete rows past their date",
        detail: `Now and every ${SERVER.purgeH} h: trips 90 days after their last use, traces after ${SERVER.traceDays} days, idempotency keys after ${SERVER.keyDays}. A failure only logs.`,
        async: true,
      },
      { from: "boot", to: "warm", text: "Start the warm-up, without waiting for it" },
      {
        from: "warm",
        to: "claude",
        text: "One small call primes the prompt cache",
        detail: "So the first real turn isn't the slow one. A failure only logs.",
        async: true,
      },
      { from: "boot", to: "boot", text: "Answer requests right away", with: true },
      {
        from: "sessions",
        to: "sessions",
        text: `Each request sweeps sessions idle over ${SERVER.sessionH} h`,
        detail: `At ${SERVER.sessions} sessions, the least recently used idle one goes first. All of them are lost on restart, by design.`,
      },
      {
        from: "sessions",
        to: "sessions",
        text: `A proposal older than ${SERVER.proposalMin} minutes turns expired when it's next read`,
      },
      { from: "gate", to: "gate", text: "Rate-limit windows roll every 60 s, per IP" },
      {
        from: "loop",
        to: "db",
        text: "Trace writes run after replies; a failure only logs",
        async: true,
      },
    ],
  },
];

export const nodeById = new Map(NODES.map((n) => [n.id, n]));
