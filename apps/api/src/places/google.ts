import type { LatLng, OpeningPeriod, Place, PlaceHours } from "@hariat/shared";
import { z } from "zod";
import type { Geocoder } from "../chat/geocode";
import { encodePolyline } from "../routing/polyline";

/**
 * Google Places API (New) Text Search, as the planner's place search. Unlike
 * Photon it knows opening hours, which the trip solver needs.
 * Docs: https://developers.google.com/maps/documentation/places/web-service/text-search
 */

export interface GooglePlacesOptions {
  url: string;
  apiKey: string;
  timeoutMs: number;
  /** Search bias around the given point, metres (Google allows up to 50 km). */
  radiusM: number;
  limit: number;
  languageCode: string;
  fetch?: typeof fetch;
}

/**
 * Only what we use. Opening hours put the request in the Enterprise SKU, the
 * priciest tier: the cost of knowing whether a stop will be open.
 */
export const PLACES_FIELD_MASK = [
  "places.id",
  "places.displayName",
  "places.formattedAddress",
  "places.location",
  "places.businessStatus",
  "places.utcOffsetMinutes",
  "places.regularOpeningHours",
  "places.currentOpeningHours",
  // A Pro field; opening hours already bill the request as Enterprise, so no extra cost.
  "places.accessibilityOptions",
].join(",");

const Point = z
  .object({
    day: z.number().int().min(0).max(6).default(0),
    hour: z.number().int().min(0).max(24).default(0),
    minute: z.number().int().min(0).max(59).default(0),
  })
  .loose();

const Hours = z
  .object({
    periods: z.array(z.object({ open: Point, close: Point.optional() }).loose()).optional(),
  })
  .loose();

const GooglePlace = z
  .object({
    id: z.string().min(1),
    displayName: z.object({ text: z.string() }).loose().optional(),
    formattedAddress: z.string().optional(),
    location: z.object({ latitude: z.number(), longitude: z.number() }).loose(),
    businessStatus: z.string().optional(),
    utcOffsetMinutes: z.number().int().optional(),
    regularOpeningHours: Hours.optional(),
    currentOpeningHours: Hours.optional(),
    accessibilityOptions: z
      .object({ wheelchairAccessibleParking: z.boolean().optional() })
      .loose()
      .optional(),
  })
  .loose();

const PlacesResponse = z.object({ places: z.array(z.unknown()).default([]) }).loose();

const toPeriod = (p: z.infer<typeof Hours>["periods"] & object): OpeningPeriod[] =>
  p.map(({ open, close }) => ({
    open: { day: open.day, hour: open.hour, minute: open.minute },
    ...(close && { close: { day: close.day, hour: close.hour, minute: close.minute } }),
  }));

/** This week's hours (holidays included) when Google has them, else the usual hours. */
function hoursOf(p: z.infer<typeof GooglePlace>): PlaceHours | undefined {
  if (p.utcOffsetMinutes === undefined) return undefined;
  const periods = p.currentOpeningHours?.periods ?? p.regularOpeningHours?.periods;
  if (!periods) return undefined;
  return { periods: toPeriod(periods), utcOffsetMinutes: p.utcOffsetMinutes };
}

const metres = (a: LatLng, b: LatLng) => {
  const rad = Math.PI / 180;
  const x = (b.lng - a.lng) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  const y = (b.lat - a.lat) * rad;
  return Math.hypot(x, y) * 6_371_000;
};

/** Turns a searchText response into places, nearest first. Closed businesses are left out. */
export function parsePlacesResponse(raw: unknown, near?: LatLng): Place[] {
  const body = PlacesResponse.safeParse(raw);
  if (!body.success) throw new Error("unexpected places response");
  const places: Place[] = [];
  for (const item of body.data.places) {
    const p = GooglePlace.safeParse(item);
    // One malformed result shouldn't sink the rest.
    if (!p.success) continue;
    const status = p.data.businessStatus;
    if (status === "CLOSED_PERMANENTLY" || status === "CLOSED_TEMPORARILY") continue;
    const hours = hoursOf(p.data);
    const parking = p.data.accessibilityOptions?.wheelchairAccessibleParking;
    places.push({
      id: p.data.id,
      name: p.data.displayName?.text || p.data.formattedAddress || "Unnamed place",
      address: p.data.formattedAddress ?? "",
      lat: p.data.location.latitude,
      lng: p.data.location.longitude,
      provider: "google",
      ...(hours && { hours }),
      ...(parking !== undefined && { wheelchairParking: parking }),
    });
  }
  if (near) places.sort((a, b) => metres(near, a) - metres(near, b));
  return places;
}

export function createGooglePlaces(opts: GooglePlacesOptions): Geocoder {
  const doFetch = opts.fetch ?? fetch;
  return async (query, near, options) => {
    const along = options?.along?.length ? options.along : undefined;
    const res = await doFetch(opts.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": opts.apiKey,
        "X-Goog-FieldMask": PLACES_FIELD_MASK,
      },
      body: JSON.stringify({
        textQuery: query,
        pageSize: opts.limit,
        languageCode: opts.languageCode,
        // Along a route, Google ranks places by the smallest detour from it.
        ...(along && {
          searchAlongRouteParameters: { polyline: { encodedPolyline: encodePolyline(along) } },
        }),
        ...(!along &&
          near && {
            locationBias: {
              circle: {
                center: { latitude: near.lat, longitude: near.lng },
                radius: Math.min(opts.radiusM, 50_000),
              },
            },
          }),
      }),
      // A timeout rejects with a TimeoutError, which the planner reports as a timeout.
      signal: AbortSignal.timeout(opts.timeoutMs),
    });
    if (!res.ok) {
      // Status only: never the key, the query or Google's message text.
      console.warn(`places request failed (HTTP ${res.status})`);
      throw new Error(`places HTTP ${res.status}`);
    }
    // Along a route, keep Google's detour order; otherwise nearest first.
    return parsePlacesResponse(await res.json(), along ? undefined : near);
  };
}
