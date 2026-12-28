// Browser settings from the repo-root .env. Vite only exposes variables prefixed
// VITE_, and bakes them in at build time. Documented in .env.example.
import { parseList, parseLngLat, parseNumber } from "./parse";

const env = import.meta.env;
const center = parseLngLat("VITE_MAP_CENTER", env.VITE_MAP_CENTER);

export const config = {
  map: {
    // Free OpenStreetMap vector tiles by default; any MapLibre style URL works.
    styleUrl: env.VITE_MAP_STYLE_URL || "https://tiles.openfreemap.org/styles/positron",
    // No configured start: show the whole world.
    center: center ?? ([0, 20] as [number, number]),
    zoom: parseNumber("VITE_MAP_ZOOM", env.VITE_MAP_ZOOM, center ? 13 : 1.5),
    /** Zoom used when showing a single place. */
    focusZoom: parseNumber("VITE_MAP_FOCUS_ZOOM", env.VITE_MAP_FOCUS_ZOOM, 15),
  },
  /** Example requests shown before the first message. */
  suggestions: parseList(env.VITE_SUGGESTIONS, [
    "Take me to Signal Hill",
    "Coffee, then the Avalon Mall",
    "From The Rooms to Quidi Vidi, stopping for gas",
  ]),
  location: {
    /** How long the browser may take to find the device. */
    timeoutMs: parseNumber("VITE_LOCATION_TIMEOUT_MS", env.VITE_LOCATION_TIMEOUT_MS, 10_000),
    /** Accept a position the browser already has if it's this recent. */
    maxAgeMs: parseNumber("VITE_LOCATION_MAX_AGE_MS", env.VITE_LOCATION_MAX_AGE_MS, 60_000),
    /** How long a location message stays up. */
    messageMs: parseNumber("VITE_LOCATION_MESSAGE_MS", env.VITE_LOCATION_MESSAGE_MS, 8_000),
    /** In trip mode, accept a fix the browser already has if it's this recent. */
    watchMaxAgeMs: parseNumber(
      "VITE_LOCATION_WATCH_MAX_AGE_MS",
      env.VITE_LOCATION_WATCH_MAX_AGE_MS,
      5_000,
    ),
  },
  directions: {
    /** Pause after typing before the From/To fields search (keeps geocoder use fair). */
    suggestDelayMs: parseNumber("VITE_SUGGEST_DELAY_MS", env.VITE_SUGGEST_DELAY_MS, 350),
    /** Covers the API's geocoder budget. */
    searchTimeoutMs: parseNumber("VITE_SEARCH_TIMEOUT_MS", env.VITE_SEARCH_TIMEOUT_MS, 8_000),
    /** Covers the API's Routes budget. */
    routeTimeoutMs: parseNumber("VITE_ROUTE_TIMEOUT_MS", env.VITE_ROUTE_TIMEOUT_MS, 10_000),
  },
  trips: {
    /** Saved-trip reads and writes are quick database calls. */
    timeoutMs: parseNumber("VITE_TRIPS_TIMEOUT_MS", env.VITE_TRIPS_TIMEOUT_MS, 8_000),
    /** A refresh that finds a disruption also looks for a way round: up to four Routes calls. */
    watchTimeoutMs: parseNumber("VITE_WATCH_TIMEOUT_MS", env.VITE_WATCH_TIMEOUT_MS, 30_000),
    /** "on": a simulated drive and road closures in trip mode (needs SIM_DISRUPTIONS=on). */
    demoTools: env.VITE_DEMO_TOOLS === "on",
    /** In trip mode, a stop counts as reached within this distance. */
    arriveRadiusM: parseNumber("VITE_ARRIVE_RADIUS_M", env.VITE_ARRIVE_RADIUS_M, 75),
    /** In trip mode, how often the remaining route is refreshed from your position. */
    rerouteMs: parseNumber("VITE_REROUTE_MS", env.VITE_REROUTE_MS, 60_000),
    /** In trip mode, when the position counts as off the route (and re-routes at once). */
    offRoute: {
      /** A GPS fix further than this from the route line is a miss (1.5 × accuracy if wider). */
      thresholdM: parseNumber("VITE_OFF_ROUTE_M", env.VITE_OFF_ROUTE_M, 50),
      /** Misses in a row before re-routing: one stray fix isn't a detour. */
      fixes: parseNumber("VITE_OFF_ROUTE_FIXES", env.VITE_OFF_ROUTE_FIXES, 3),
      /** Least time between a re-route and an off-route re-route (Routes calls are billed). */
      minGapMs: parseNumber("VITE_OFF_ROUTE_MIN_GAP_MS", env.VITE_OFF_ROUTE_MIN_GAP_MS, 15_000),
    },
  },
  voice: {
    /** Language to listen and speak in, e.g. "fr-CA". Empty: the browser's. */
    lang: env.VITE_VOICE_LANG ?? "",
    /** How sure the speech service must be of a spoken "confirm" (0 to 1). */
    confirmConfidence: parseNumber(
      "VITE_VOICE_CONFIRM_CONFIDENCE",
      env.VITE_VOICE_CONFIRM_CONFIDENCE,
      0.7,
    ),
    /** How long after a trip is read out a spoken "confirm" counts. */
    confirmWindowMs: parseNumber(
      "VITE_VOICE_CONFIRM_WINDOW_MS",
      env.VITE_VOICE_CONFIRM_WINDOW_MS,
      20_000,
    ),
    /** In trip mode, typing is locked above this speed. */
    motion: {
      lockKmh: parseNumber("VITE_DRIVING_LOCK_KMH", env.VITE_DRIVING_LOCK_KMH, 10),
      // Long enough that GPS error is small next to the distance a car covers.
      windowMs: 8_000,
    },
    /** Typing unlocks after this long below that speed: longer than most red lights. */
    drivingHoldMs: parseNumber("VITE_DRIVING_HOLD_MS", env.VITE_DRIVING_HOLD_MS, 60_000),
  },
  /** Longer than the planner's whole-turn limit (PLAN_TURN_DEADLINE_MS, 10 s), so the API answers first. */
  chatTimeoutMs: parseNumber("VITE_CHAT_TIMEOUT_MS", env.VITE_CHAT_TIMEOUT_MS, 20_000),
  /** Confirming or rejecting a proposed trip: one database write. */
  confirmTimeoutMs: parseNumber("VITE_CONFIRM_TIMEOUT_MS", env.VITE_CONFIRM_TIMEOUT_MS, 10_000),
} as const;
