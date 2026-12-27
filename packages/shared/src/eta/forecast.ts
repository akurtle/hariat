import type { TravelMode } from "../schemas/route";
import { ETA_PARAMS } from "./params";
import { seededRandom } from "./random";

/**
 * A range around the arrival time (capability E, DECISIONS 50). The middle is the routing
 * provider's own time; the spread is a PROTOTYPE fitted on SIMULATED trips
 * (apps/api/eval/eta). It says how much such trips vary, not what the road is doing.
 */
export const ETA_MODEL = "prototype-sim-v1";
export const ETA_LABEL = "Prototype model: simulated data, not trained on real trips.";

export type EtaBucket = "rush" | "day" | "night";
export const TRAFFIC_LEVELS = ["light", "moderate", "heavy"] as const;
export type TrafficLevel = (typeof TRAFFIC_LEVELS)[number];

export interface EtaParams {
  /** Spread (log scale) of one driving leg, by time of day and traffic now. */
  leg: Record<EtaBucket, Record<TrafficLevel, number>>;
  /** Spread shared by every leg of a trip: a slow day is slow everywhere. */
  trip: number;
  /** Spread of the time spent at a stop. */
  visit: number;
}

/** Walking and cycling barely depend on traffic. Assumed, not fitted. */
const UNPOWERED_SPREAD = 0.08;
const DRAWS = 2_000;

export interface EtaInput {
  legs: { durationSeconds: number; staticDurationSeconds?: number }[];
  /** Minutes at the stop each leg ends at (the last is ignored). */
  dwellMinutes: (number | null)[];
  /** Minutes waiting for each of those stops to open. */
  waitMinutes?: number[];
  mode: TravelMode;
  /** When the trip leaves (ms), and the traveller's clock. */
  departAt: number;
  utcOffsetMinutes: number;
  /** The same seed gives the same range: use the trip's id. */
  seed: string;
  /** Arrive by (ms). */
  deadlineAt?: number | null;
  /** Driving so far: how long it took against what the route said, and how much is done. */
  progress?: { ratio: number; share: number };
}

export interface EtaRange {
  /** ISO times: a tenth of the simulated trips arrive before p10, a tenth after p90. */
  p10: string;
  p50: string;
  p90: string;
}

export interface EtaForecast extends EtaRange {
  /** One per leg, the last being the destination. */
  stops: EtaRange[];
  confidence: "high" | "medium" | "low";
  /** What widens the range most, biggest first: a leg (by index) or the visits. */
  drivers: ({ kind: "traffic"; leg: number } | { kind: "visits"; count: number })[];
  /** Only with a deadline. A word, not a percentage: the model isn't that precise. */
  deadline?: "on_track" | "at_risk" | "unlikely";
  model: typeof ETA_MODEL;
}

export function bucketOf(atMs: number, utcOffsetMinutes: number): EtaBucket {
  const local = new Date(atMs + utcOffsetMinutes * 60_000);
  const h = local.getUTCHours();
  const weekday = local.getUTCDay() % 6 !== 0;
  if (weekday && ((h >= 7 && h < 9) || (h >= 16 && h < 18))) return "rush";
  return h >= 6 && h < 21 ? "day" : "night";
}

/** From the provider's time with traffic against its time without. */
export function trafficLevel(leg: EtaInput["legs"][number]): TrafficLevel {
  const ratio = leg.staticDurationSeconds ? leg.durationSeconds / leg.staticDurationSeconds : 1;
  return ratio < 1.15 ? "light" : ratio < 1.4 ? "moderate" : "heavy";
}

/** Variance of a log-normal factor with median 1. */
const variance = (s: number) => (Math.exp(s * s) - 1) * Math.exp(s * s);

export function forecastEta(input: EtaInput, params: EtaParams = ETA_PARAMS): EtaForecast | null {
  const { legs, dwellMinutes, waitMinutes, mode, departAt, deadlineAt, progress } = input;
  if (legs.length === 0) return null;

  // A trip running slow so far probably stays slow, but its start can't decide it all.
  const weight = Math.min(0.5, Math.max(0, progress?.share ?? 0));
  const ratio = Math.min(2, Math.max(0.5, progress?.ratio ?? 1));
  const pace = 1 + weight * (ratio - 1);

  // Each leg's spread depends on when it's driven, by the provider's times.
  let clock = departAt;
  const drive = mode === "drive";
  const visits = legs.map((_, i) => (i < legs.length - 1 ? (dwellMinutes[i] ?? 0) * 60 : 0));
  const waits = legs.map((_, i) => (i < legs.length - 1 ? (waitMinutes?.[i] ?? 0) * 60 : 0));
  const parts = legs.map((leg, i) => {
    const spread = drive
      ? params.leg[bucketOf(clock, input.utcOffsetMinutes)][trafficLevel(leg)]
      : UNPOWERED_SPREAD;
    const seconds = leg.durationSeconds * pace;
    clock += (seconds + waits[i]! + visits[i]!) * 1000;
    return { seconds, spread };
  });
  const tripSpread = drive ? params.trip : 0;

  const rng = seededRandom(input.seed);
  const arrivals = legs.map(() => new Float64Array(DRAWS));
  for (let d = 0; d < DRAWS; d++) {
    const day = Math.exp(tripSpread * rng.normal());
    let t = 0;
    for (let i = 0; i < parts.length; i++) {
      t += parts[i]!.seconds * day * Math.exp(parts[i]!.spread * rng.normal());
      arrivals[i]![d] = t;
      // Drawn even for no visit, so adding one doesn't reshuffle the other draws.
      t += waits[i]! + visits[i]! * Math.exp(params.visit * rng.normal());
    }
  }
  const iso = (seconds: number) => new Date(departAt + seconds * 1000).toISOString();
  const last = arrivals.at(-1)!;
  const onTime =
    deadlineAt != null
      ? last.filter((s) => departAt + s * 1000 <= deadlineAt).length / DRAWS
      : null;
  const stops = arrivals.map((a): EtaRange => {
    a.sort();
    const at = (q: number) => iso(a[Math.floor(q * (DRAWS - 1))]!);
    return { p10: at(0.1), p50: at(0.5), p90: at(0.9) };
  });

  const range = stops.at(-1)!;
  const width = (Date.parse(range.p90) - Date.parse(range.p10)) / 1000;
  const relative = width / Math.max(1, (Date.parse(range.p50) - departAt) / 1000);
  // Five minutes either way of nothing much is certain enough, however short the trip.
  const confidence =
    width <= 300 || relative <= 0.25 ? "high" : relative <= 0.45 ? "medium" : "low";

  const visitCount = visits.filter((v) => v > 0).length;
  const sources = [
    ...parts.map((p, leg) => ({
      driver: { kind: "traffic" as const, leg },
      variance: drive ? p.seconds ** 2 * variance(p.spread) : 0,
    })),
    {
      driver: { kind: "visits" as const, count: visitCount },
      variance: visits.reduce((n, v) => n + v ** 2 * variance(params.visit), 0),
    },
  ].filter((s) => s.variance > 0);
  sources.sort((a, b) => b.variance - a.variance);
  const drivers = sources
    .slice(0, 2)
    .filter((s) => s.variance >= sources[0]!.variance * 0.4)
    .map((s) => s.driver);

  return {
    ...range,
    stops,
    confidence,
    drivers,
    ...(onTime !== null && {
      deadline: onTime >= 0.9 ? "on_track" : onTime >= 0.4 ? "at_risk" : "unlikely",
    }),
    model: ETA_MODEL,
  };
}

/** "traffic on the way to Avalon Mall and the time spent at 2 stops", or null. */
export function driversText(eta: EtaForecast, legEnds: string[]): string | null {
  const parts = eta.drivers.map((d) =>
    d.kind === "visits"
      ? `the time spent at ${d.count === 1 ? "the stop" : `${d.count} stops`}`
      : `traffic on the way to ${legEnds[d.leg] ?? "the next stop"}`,
  );
  return parts.length ? parts.join(" and ") : null;
}
