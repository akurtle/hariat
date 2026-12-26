import { z } from "zod";

/**
 * A WGS84 coordinate. Only the server's maps adapter produces these: the model
 * never supplies raw coordinates (it references places by place_ref instead).
 */
export const LatLng = z
  .object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  })
  .strict();
export type LatLng = z.infer<typeof LatLng>;

/** Mean Earth radius, metres. */
export const EARTH_RADIUS_M = 6_371_000;

/** Straight-line distance in metres (haversine). */
export function metersBetween(a: LatLng, b: LatLng): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

/** Decimal places that keep a position to roughly 110 m: enough to bias a search. */
export const SEARCH_PRECISION_DECIMALS = 3;

/** Coarsen a position before it leaves the browser or reaches a log. */
export function roundLatLng(p: LatLng, decimals = SEARCH_PRECISION_DECIMALS): LatLng {
  const f = 10 ** decimals;
  return { lat: Math.round(p.lat * f) / f, lng: Math.round(p.lng * f) / f };
}
