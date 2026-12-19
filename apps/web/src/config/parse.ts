// Pure parsers for VITE_* strings. Kept separate from env.ts so they're testable
// without a Vite environment.

/** A finite number, or the fallback when unset. */
export function parseNumber(name: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number`);
  return n;
}

/** "lat,lng" -> [lng, lat] (MapLibre order), or null when unset. */
export function parseLngLat(name: string, raw: string | undefined): [number, number] | null {
  if (!raw || raw.trim() === "") return null;
  const parts = raw.split(",").map((part) => Number(part.trim()));
  const [lat, lng] = parts;
  const valid =
    parts.length === 2 &&
    lat !== undefined &&
    lng !== undefined &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180;
  if (!valid) throw new Error(`${name} must look like "lat,lng"`);
  return [lng, lat];
}

/** "a|b|c" -> ["a", "b", "c"], or the fallback when unset or empty. */
export function parseList(raw: string | undefined, fallback: string[]): string[] {
  const items =
    raw
      ?.split("|")
      .map((s) => s.trim())
      .filter(Boolean) ?? [];
  return items.length > 0 ? items : fallback;
}
