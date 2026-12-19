// Browser settings from the repo-root .env. Vite only exposes variables prefixed
// VITE_, and bakes them in at build time. Documented in .env.example.

const env = import.meta.env;

function number(name: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number`);
  return n;
}

/** "lat,lng" -> [lng, lat] for MapLibre. Unset means no starting place: show the world. */
function lngLat(name: string, raw: string | undefined): [number, number] | null {
  if (!raw) return null;
  const [lat, lng] = raw.split(",").map((part) => Number(part.trim()));
  if (lat === undefined || lng === undefined || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw new Error(`${name} must look like "lat,lng"`);
  }
  return [lng, lat];
}

/** "a|b|c" -> ["a", "b", "c"]. */
function list(raw: string | undefined, fallback: string[]): string[] {
  const items =
    raw
      ?.split("|")
      .map((s) => s.trim())
      .filter(Boolean) ?? [];
  return items.length > 0 ? items : fallback;
}

const center = lngLat("VITE_MAP_CENTER", env.VITE_MAP_CENTER);

export const config = {
  map: {
    // Free OpenStreetMap vector tiles by default; any MapLibre style URL works.
    styleUrl: env.VITE_MAP_STYLE_URL || "https://tiles.openfreemap.org/styles/positron",
    center: center ?? ([0, 20] as [number, number]),
    zoom: number("VITE_MAP_ZOOM", env.VITE_MAP_ZOOM, center ? 13 : 1.5),
    /** Zoom used when showing a single place. */
    focusZoom: number("VITE_MAP_FOCUS_ZOOM", env.VITE_MAP_FOCUS_ZOOM, 15),
  },
  /** Example requests shown before the first message. */
  suggestions: list(env.VITE_SUGGESTIONS, [
    "Coffee near me",
    "The nearest pharmacy",
    "A park, then a bakery",
  ]),
  /** Covers the API's AI and search budgets together. */
  chatTimeoutMs: number("VITE_CHAT_TIMEOUT_MS", env.VITE_CHAT_TIMEOUT_MS, 25_000),
};
