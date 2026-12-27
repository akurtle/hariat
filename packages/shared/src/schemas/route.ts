import { z } from "zod";
import { LatLng } from "./geo";

export const ROUTE_LIMITS = {
  /** Origin + destination + up to 8 stops in between. Google bills 11+ intermediates higher. */
  stopsMax: 10,
  bodyMaxBytes: 4 * 1024,
  /** Other routes shown beside the recommended one: 3 routes in all, as Google offers. */
  alternativesMax: 2,
  /** An alternative more than this much slower than the recommended route isn't shown. */
  alternativeMaxExtraRatio: 0.5,
  /** Routes that never get this far apart (metres) are the same route, shown once. */
  alternativeMinSeparationM: 150,
  /** Pass-through points that keep a saved trip on the route that was chosen: 1 per leg. */
  viaMax: 9,
} as const;

export const TravelMode = z.enum(["drive", "walk", "bicycle"]);
export type TravelMode = z.infer<typeof TravelMode>;

/** Road features a driving route should stay off. Google avoids them "where reasonable". */
export const ROUTE_AVOIDS = ["tolls", "highways"] as const;
export const RouteAvoid = z.enum(ROUTE_AVOIDS);
export type RouteAvoid = z.infer<typeof RouteAvoid>;

/**
 * A point the route passes through without stopping, on the leg that starts at stop `leg`.
 * Taken from a route the traveller chose, so the same route comes back later.
 */
export const ViaPoint = z
  .object({
    leg: z
      .number()
      .int()
      .min(0)
      .max(ROUTE_LIMITS.stopsMax - 2),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  })
  .strict();
export type ViaPoint = z.infer<typeof ViaPoint>;

/** Stops in visiting order: the first is the origin, the last the destination. */
export const RouteRequest = z
  .object({
    stops: z.array(LatLng).min(2).max(ROUTE_LIMITS.stopsMax),
    mode: TravelMode.default("drive"),
    /** Driving only; ignored for walking and cycling. */
    avoid: z.array(RouteAvoid).max(ROUTE_AVOIDS.length).optional(),
    /** Driving only: also ask what the tolls cost, for a budget. Google bills this higher. */
    tollPrices: z.boolean().optional(),
    /** Also find other routes, each compared with the recommended one. */
    alternatives: z.boolean().optional(),
    /** Follow a route chosen earlier. Not with alternatives: it asks for that one route. */
    via: z.array(ViaPoint).max(ROUTE_LIMITS.viaMax).optional(),
  })
  .strict()
  .refine((r) => !(r.alternatives && r.via?.length), {
    message: "Ask for alternatives or follow via points, not both.",
  })
  .refine((r) => (r.via ?? []).every((v) => v.leg < r.stops.length - 1), {
    message: "Each via point must be on a leg between two of the stops.",
  });
export type RouteRequest = z.infer<typeof RouteRequest>;

/** An amount of money, in units of the currency (2.5 is two and a half dollars). */
export interface Money {
  currency: string;
  amount: number;
}

export interface RouteLeg {
  distanceMeters: number;
  durationSeconds: number;
  /** Without traffic, when the provider gives it. */
  staticDurationSeconds?: number;
}

/**
 * A route as computed by the routing provider. Every number here comes from the
 * provider's response: nothing is estimated locally and the model never supplies any.
 */
export interface Route {
  provider: "google";
  mode: TravelMode;
  /** True only when durationSeconds accounts for current traffic. */
  trafficAware: boolean;
  distanceMeters: number;
  durationSeconds: number;
  staticDurationSeconds?: number;
  /** One per gap between consecutive stops. */
  legs: RouteLeg[];
  /** The whole route as a line, for drawing. */
  path: LatLng[];
  /** Notices to show with the route (from the provider, plus beta-mode warnings). */
  warnings: string[];
  /**
   * Set only when tolls were avoided or priced: true if the route has them (when
   * avoided: Google found no reasonable way around), false if it has none.
   */
  tolls?: boolean;
  /**
   * What the tolls cost, one amount per currency, cash price (no toll passes). Set
   * only when prices were asked for and Google has them; tolls with no price leave it out.
   */
  tollPrice?: Money[];
  /**
   * Set only when alternatives were asked for. A short label for the map ("Fastest · 18 min"),
   * the sentences saying why it's recommended, and the other routes found, compared with it.
   * All written by code from the provider's numbers.
   */
  label?: string;
  why?: string[];
  alternatives?: RouteAlternative[];
}

/** Another route for the same stops, and how it compares with the recommended one. */
export interface RouteAlternative {
  /** For the map: "+4 min · more traffic". */
  label: string;
  /** What's different, one sentence each: time, traffic, distance, tolls. */
  details: string[];
  /** Points that make the provider take this route again, kept if it's chosen. */
  via: ViaPoint[];
  route: Route;
}
