import type { LatLng, TravelMode } from "@hariat/shared";
import { z } from "zod";
import { kindForStatus, type RoutingPreference } from "./google";
import { RoutingError } from "./types";

/**
 * Travel time and distance between every pair of places, for the trip solver.
 * Google Routes API computeRouteMatrix, over REST.
 * Docs: https://developers.google.com/maps/documentation/routes/compute_route_matrix
 */

export interface MatrixCell {
  seconds: number;
  meters: number;
}

/** cells[i][j]: from points[i] to points[j]; null when there's no route. */
export type Matrix = (points: LatLng[], mode: TravelMode) => Promise<(MatrixCell | null)[][]>;

/** Google's limit is 625 elements a request (25 × 25); we stay inside one request. */
export const MATRIX_MAX_POINTS = 25;

export interface GoogleMatrixOptions {
  url: string;
  apiKey: string;
  timeoutMs: number;
  preference: RoutingPreference;
  fetch?: typeof fetch;
}

export const MATRIX_FIELD_MASK =
  "originIndex,destinationIndex,status,condition,distanceMeters,duration";

const TRAVEL_MODE: Record<TravelMode, string> = {
  drive: "DRIVE",
  walk: "WALK",
  bicycle: "BICYCLE",
};

const waypoint = (p: LatLng) => ({
  waypoint: { location: { latLng: { latitude: p.lat, longitude: p.lng } } },
});

export function buildMatrixBody(points: LatLng[], mode: TravelMode, preference: RoutingPreference) {
  const all = points.map(waypoint);
  return {
    origins: all,
    destinations: all,
    travelMode: TRAVEL_MODE[mode],
    // TRAFFIC_AWARE_OPTIMAL caps a matrix at 100 elements, so never more than TRAFFIC_AWARE.
    ...(mode === "drive" && {
      routingPreference: preference === "TRAFFIC_UNAWARE" ? preference : "TRAFFIC_AWARE",
    }),
  };
}

// Proto3 JSON leaves out zero values: a missing index or number means 0.
const Element = z
  .object({
    originIndex: z.number().int().nonnegative().default(0),
    destinationIndex: z.number().int().nonnegative().default(0),
    status: z.object({ code: z.number().optional() }).loose().optional(),
    condition: z.string().optional(),
    distanceMeters: z.number().nonnegative().default(0),
    duration: z
      .string()
      .regex(/^\d+(?:\.\d+)?s$/)
      .transform((s) => Math.round(Number(s.slice(0, -1))))
      .default(0),
  })
  .loose();

/** Elements arrive in any order; each says which pair it is. */
export function parseMatrixResponse(raw: unknown, n: number): (MatrixCell | null)[][] {
  const parsed = z.array(Element).safeParse(raw);
  if (!parsed.success) throw new RoutingError("upstream", "unexpected matrix response");
  const cells: (MatrixCell | null)[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? { seconds: 0, meters: 0 } : null)),
  );
  for (const e of parsed.data) {
    if (e.originIndex >= n || e.destinationIndex >= n) continue;
    if (e.originIndex === e.destinationIndex) continue;
    const failed = (e.status?.code ?? 0) !== 0 || e.condition !== "ROUTE_EXISTS";
    cells[e.originIndex]![e.destinationIndex] = failed
      ? null
      : { seconds: e.duration, meters: e.distanceMeters };
  }
  return cells;
}

export function createGoogleMatrix(opts: GoogleMatrixOptions): Matrix {
  const doFetch = opts.fetch ?? fetch;
  return async (points, mode) => {
    if (points.length < 2 || points.length > MATRIX_MAX_POINTS) {
      throw new RoutingError("bad_request", `matrix needs 2-${MATRIX_MAX_POINTS} points`);
    }
    let res: Response;
    try {
      res = await doFetch(opts.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": opts.apiKey,
          "X-Goog-FieldMask": MATRIX_FIELD_MASK,
        },
        body: JSON.stringify(buildMatrixBody(points, mode, opts.preference)),
        signal: AbortSignal.timeout(opts.timeoutMs),
      });
    } catch (err) {
      const name = (err as Error).name;
      if (name === "TimeoutError" || name === "AbortError") throw new RoutingError("timeout");
      throw new RoutingError("upstream", "network error");
    }
    if (!res.ok) {
      const kind = kindForStatus(res.status);
      console.warn(`route matrix request failed (HTTP ${res.status}, ${kind})`);
      throw new RoutingError(kind);
    }
    let raw: unknown;
    try {
      raw = await res.json();
    } catch (err) {
      if ((err as Error).name === "TimeoutError") throw new RoutingError("timeout");
      throw new RoutingError("upstream", "response was not JSON");
    }
    return parseMatrixResponse(raw, points.length);
  };
}
