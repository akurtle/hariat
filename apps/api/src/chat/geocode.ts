import type { LatLng, Place } from "@hariat/shared";
import { z } from "zod";
import { byDistanceToPath, midpointOf } from "../routing/geometry";

export interface GeocoderOptions {
  /** Photon-compatible endpoint. Every coordinate on the map comes from here, never the model. */
  url: string;
  userAgent: string;
  lang: string;
  timeoutMs: number;
  radiusKm: number;
  duplicateRadiusM: number;
  limit: number;
}

export interface SearchOptions {
  /**
   * Search along this route instead of around a point: places ranked by how little
   * they take you off it. `near` is ignored when this is set.
   */
  along?: LatLng[];
  /**
   * Extra place data to ask for: fuel types, EV plugs. Google bills these at its top tier,
   * so only searches that need them ask. Photon has neither and ignores this.
   */
  extras?: ("fuel" | "ev")[];
}

export type Geocoder = (query: string, near?: LatLng, opts?: SearchOptions) => Promise<Place[]>;

const PhotonResponse = z.object({
  features: z.array(
    z.object({
      geometry: z.object({ coordinates: z.tuple([z.number(), z.number()]) }),
      properties: z
        .object({
          osm_type: z.string().optional(),
          osm_id: z.number().optional(),
          name: z.string().optional(),
          housenumber: z.string().optional(),
          street: z.string().optional(),
          district: z.string().optional(),
          city: z.string().optional(),
          state: z.string().optional(),
          country: z.string().optional(),
        })
        .loose(),
    }),
  ),
});

const EARTH_RADIUS_M = 6_371_000;
const KM_PER_DEGREE_LAT = (Math.PI * EARTH_RADIUS_M) / 180 / 1000;

/**
 * Search near the map first, then everywhere if nothing local matches
 * (so "coffee" finds local cafés, while a far-away city still works).
 * Photon has no route search, so along a route it looks around the route's
 * midpoint and puts the places closest to the route line first.
 */
export function createGeocoder(opts: GeocoderOptions): Geocoder {
  return async (query, near, options) => {
    const along = options?.along;
    if (along && along.length > 0) {
      return byDistanceToPath(await nearby(opts, query, midpointOf(along)), along);
    }
    return nearby(opts, query, near);
  };
}

async function nearby(opts: GeocoderOptions, query: string, near: LatLng | undefined) {
  if (near) {
    const local = await search(opts, query, near, true);
    if (local.length > 0) return local;
  }
  return search(opts, query, near, false);
}

async function search(
  opts: GeocoderOptions,
  query: string,
  near: LatLng | undefined,
  bounded: boolean,
): Promise<Place[]> {
  const url = new URL(opts.url);
  url.searchParams.set("q", query);
  url.searchParams.set("limit", String(opts.limit * 2)); // headroom for de-duplication
  url.searchParams.set("lang", opts.lang);
  if (near) {
    url.searchParams.set("lat", near.lat.toFixed(3));
    url.searchParams.set("lon", near.lng.toFixed(3));
    if (bounded) url.searchParams.set("bbox", boundingBox(near, opts.radiusKm));
  }

  const res = await fetch(url, {
    headers: { "User-Agent": opts.userAgent },
    signal: AbortSignal.timeout(opts.timeoutMs),
  });
  if (!res.ok) throw new Error(`geocoder responded ${res.status}`);
  const body = PhotonResponse.parse(await res.json());

  const seen = new Set<string>();
  const places: Place[] = [];
  for (const [i, f] of body.features.entries()) {
    const p = f.properties;
    const [lng, lat] = f.geometry.coordinates;
    const id = p.osm_type && p.osm_id ? `${p.osm_type}${p.osm_id}` : `${query}-${i}`;

    const street = [p.housenumber, p.street].filter(Boolean).join(" ");
    const name = p.name ?? (street || query);
    const address =
      [street !== name ? street : "", p.district, p.city, p.state]
        .filter((part, idx, all) => part && all.indexOf(part) === idx)
        .join(", ") ||
      (p.country ?? "");

    // OSM often has the same place as both a point and an outline, with slightly
    // different addresses: treat a nearby place with the same name as one.
    const duplicate = places.some(
      (q) =>
        q.name.toLowerCase() === name.toLowerCase() &&
        roughMetres(q, { lat, lng }) < opts.duplicateRadiusM,
    );
    if (seen.has(id) || duplicate) continue;
    seen.add(id);

    places.push({ id, name, address, lat, lng });
    if (places.length === opts.limit) break;
  }
  return places;
}

/** "minLng,minLat,maxLng,maxLat" covering radiusKm around a point. */
function boundingBox(c: LatLng, radiusKm: number): string {
  const dLat = radiusKm / KM_PER_DEGREE_LAT;
  const dLng = dLat / Math.max(Math.cos((c.lat * Math.PI) / 180), 0.01);
  return [c.lng - dLng, c.lat - dLat, c.lng + dLng, c.lat + dLat]
    .map((n) => n.toFixed(3))
    .join(",");
}

/** Equirectangular approximation: plenty for "is this the same building?". */
function roughMetres(a: LatLng, b: LatLng): number {
  const rad = Math.PI / 180;
  const x = (b.lng - a.lng) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  const y = (b.lat - a.lat) * rad;
  return Math.hypot(x, y) * EARTH_RADIUS_M;
}
