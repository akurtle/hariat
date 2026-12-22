import { z } from "zod";
import type { Place } from "./chat";
import { LatLng } from "./geo";

/** Limits for the From/To place search (shared by the API and the form). */
export const PLACE_SEARCH_LIMITS = {
  /** Shorter queries match too much to be useful, and spend geocoder quota for nothing. */
  queryMinChars: 3,
  queryMaxChars: 200,
  bodyMaxBytes: 2 * 1024,
} as const;

/** Sent as a POST body, so what the user types stays out of URLs and access logs. */
export const PlaceSearchRequest = z
  .object({
    query: z
      .string()
      .trim()
      .min(PLACE_SEARCH_LIMITS.queryMinChars)
      .max(PLACE_SEARCH_LIMITS.queryMaxChars),
    /** Map centre, rounded in the browser: results near it come first. */
    near: LatLng.optional(),
  })
  .strict();
export type PlaceSearchRequest = z.infer<typeof PlaceSearchRequest>;

export interface PlaceSearchResponse {
  places: Place[];
}
