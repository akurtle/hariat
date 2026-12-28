import { z } from "zod";
import { ROUTE_LIMITS, RouteRequest, type Route } from "./route";

/** Disruptions on the way, checked on each trip-mode refresh (capability F, DECISIONS 51). */

export const DISRUPTION_LIMITS = {
  bodyMaxBytes: 16 * 1024,
  /** Disruptions a traveller has already been told about on this trip. */
  ignoreMax: 100,
  descriptionMaxChars: 200,
  /** Longest a simulated disruption lasts. */
  simMinutesMax: 240,
} as const;

export const DisruptionKind = z.enum(["closure", "congestion", "weather", "fuel_unavailable"]);
export type DisruptionKind = z.infer<typeof DisruptionKind>;
export const DisruptionSeverity = z.enum(["low", "medium", "high"]);
export type DisruptionSeverity = z.infer<typeof DisruptionSeverity>;
export const DisruptionSource = z.enum(["SIMULATED", "PROVIDER", "USER"]);
export type DisruptionSource = z.infer<typeof DisruptionSource>;

const Position = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);
const Ring = z
  .array(Position)
  .min(4)
  .max(200)
  .refine((r) => r[0]![0] === r.at(-1)![0] && r[0]![1] === r.at(-1)![1], {
    message: "A ring must end where it starts.",
  });
/** GeoJSON, so longitude comes first. */
export const DisruptionGeometry = z.discriminatedUnion("type", [
  z
    .object({ type: z.literal("LineString"), coordinates: z.array(Position).min(2).max(200) })
    .strict(),
  z.object({ type: z.literal("Polygon"), coordinates: z.array(Ring).min(1).max(10) }).strict(),
]);
export type DisruptionGeometry = z.infer<typeof DisruptionGeometry>;

/** The route from here, and whether anything on it needs attention. */
export const RouteWatchRequest = z
  .object({
    route: RouteRequest.refine((r) => !r.alternatives, { message: "Watch one route." }),
    /** Minutes at the stop each leg ends at, to know when later legs are driven. */
    dwellMinutes: z.array(z.number().min(0).max(1440)).max(ROUTE_LIMITS.stopsMax).optional(),
    /** Disruptions already shown on this trip: one alert each. */
    ignore: z.array(z.uuid()).max(DISRUPTION_LIMITS.ignoreMax).default([]),
    /**
     * The least traffic delay seen on each leg so far (seconds). A jump against it is
     * congestion. Left out when there's nothing to compare with.
     */
    delaysBefore: z
      .array(z.number().min(0).max(86_400).nullable())
      .max(ROUTE_LIMITS.stopsMax)
      .optional(),
  })
  .strict();
export type RouteWatchRequest = z.input<typeof RouteWatchRequest>;

export interface DisruptionAlert {
  id: string;
  kind: DisruptionKind;
  severity: DisruptionSeverity;
  /** From the stored record, never from the description. */
  source: DisruptionSource;
  /** Untrusted text from whoever reported it: shown as text, never acted on. */
  description: string | null;
  /** The leg of the watched route it's on, and how far ahead it starts. */
  leg: number;
  metersAhead: number;
  /** Congestion only: traffic delay added on that leg since it was last quiet. */
  addedDelaySeconds?: number;
  /**
   * reroute: another route avoids it. no_way_round: looked, and none does. unavailable: the
   * search failed. info: not looked for (an unconfirmed report, or a stop with no fuel).
   */
  outcome: "reroute" | "no_way_round" | "unavailable" | "info";
  reroute?: { id: string; route: Route };
}

export interface RouteWatchResponse {
  route: Route;
  /** False when the disruption list couldn't be read: no alert doesn't mean all clear. */
  checked: boolean;
  /** Every known disruption still ahead, alerted or not. */
  ahead: string[];
  alert: DisruptionAlert | null;
}

/** Accept a reroute offered by the watch: the trip's next revision follows it. */
export const RerouteRequest = z.object({ rerouteId: z.uuid() }).strict();
export type RerouteRequest = z.infer<typeof RerouteRequest>;

/** Development only (SIM_DISRUPTIONS=on). The source is always SIMULATED. */
export const SimDisruptionRequest = z
  .object({
    kind: DisruptionKind,
    severity: DisruptionSeverity.default("high"),
    description: z.string().trim().min(1).max(DISRUPTION_LIMITS.descriptionMaxChars).optional(),
    geometry: DisruptionGeometry,
    minutes: z.number().int().min(1).max(DISRUPTION_LIMITS.simMinutesMax).default(60),
  })
  .strict();
export type SimDisruptionRequest = z.input<typeof SimDisruptionRequest>;
