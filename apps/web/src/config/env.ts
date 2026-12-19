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
    "Coffee near me",
    "The nearest pharmacy",
    "A park, then a bakery",
  ]),
  /** Covers the API's AI and search budgets together. */
  chatTimeoutMs: parseNumber("VITE_CHAT_TIMEOUT_MS", env.VITE_CHAT_TIMEOUT_MS, 25_000),
} as const;
