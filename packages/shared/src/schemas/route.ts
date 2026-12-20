import { z } from "zod";
import { LatLng } from "./geo";

export const ROUTE_LIMITS = {
  /** Origin + destination + up to 8 stops in between. Google bills 11+ intermediates higher. */
  stopsMax: 10,
  bodyMaxBytes: 4 * 1024,
} as const;

export const TravelMode = z.enum(["drive", "walk", "bicycle"]);
export type TravelMode = z.infer<typeof TravelMode>;

/** Stops in visiting order: the first is the origin, the last the destination. */
export const RouteRequest = z
  .object({
    stops: z.array(LatLng).min(2).max(ROUTE_LIMITS.stopsMax),
    mode: TravelMode.default("drive"),
  })
  .strict();
export type RouteRequest = z.infer<typeof RouteRequest>;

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
}
