import {
  TRAFFIC_LEVELS,
  seededRandom,
  trafficLevel,
  type EtaBucket,
  type EtaParams,
  type TrafficLevel,
} from "@hariat/shared";

/**
 * SIMULATED trips for the ETA prototype (DECISIONS 14). Nothing here is measured. Every
 * number below is an assumption about how driving times vary:
 *
 *  - The provider's time is right on average, with its error growing with congestion and at
 *    rush hour.
 *  - A slow day slows every leg of a trip (5%).
 *  - One leg in 25 meets an incident the provider didn't know of: 1.3 to 1.8 times as long.
 *  - Time at a stop varies by about 40%.
 *
 * The incidents aren't part of the model being fitted, so the calibration test can fail.
 */
const ASSUMED = {
  legError: { rush: 0.12, day: 0.08, night: 0.05 } satisfies Record<EtaBucket, number>,
  /** Added error per unit of congestion (time with traffic ÷ time without − 1). */
  perCongestion: 0.15,
  congestion: { rush: 0.35, day: 0.15, night: 0.03 } satisfies Record<EtaBucket, number>,
  dayError: 0.05,
  incidentRate: 0.04,
  visitError: 0.4,
};

/** Local start times that fall in each bucket, on a Wednesday (UTC used as local). */
const START: Record<EtaBucket, string> = {
  rush: "2026-01-07T16:00:00Z",
  day: "2026-01-07T11:00:00Z",
  night: "2026-01-07T22:00:00Z",
};
export const BUCKETS = Object.keys(START) as EtaBucket[];

export interface SimTrip {
  bucket: EtaBucket;
  departAt: number;
  legs: { durationSeconds: number; staticDurationSeconds: number; actualSeconds: number }[];
  visits: { minutes: number; actualSeconds: number }[];
}

export function simulateTrips(count: number, seed: string): SimTrip[] {
  const rng = seededRandom(seed);
  return Array.from({ length: count }, () => {
    const bucket = BUCKETS[Math.floor(rng.uniform() * BUCKETS.length)]!;
    const day = Math.exp(ASSUMED.dayError * rng.normal());
    const legs = Array.from({ length: 1 + Math.floor(rng.uniform() * 4) }, () => {
      const staticDurationSeconds = 180 + rng.uniform() * 1_320;
      const congestion = ASSUMED.congestion[bucket] * 2 * rng.uniform();
      const durationSeconds = staticDurationSeconds * (1 + congestion);
      const error = ASSUMED.legError[bucket] + ASSUMED.perCongestion * congestion;
      const incident = rng.uniform() < ASSUMED.incidentRate ? 1.3 + 0.5 * rng.uniform() : 1;
      const actualSeconds = durationSeconds * day * Math.exp(error * rng.normal()) * incident;
      return { durationSeconds, staticDurationSeconds, actualSeconds };
    });
    const visits = legs.slice(1).map(() => {
      const minutes = [5, 10, 15, 30, 45][Math.floor(rng.uniform() * 5)]!;
      return { minutes, actualSeconds: minutes * 60 * Math.exp(ASSUMED.visitError * rng.normal()) };
    });
    return { bucket, departAt: Date.parse(START[bucket]), legs, visits };
  });
}

/** Spread from the middle 80%, so a few incidents don't set it alone. */
function spreadOf(logs: number[]): number {
  if (logs.length < 100) throw new Error(`only ${logs.length} samples: simulate more trips`);
  const s = [...logs].sort((a, b) => a - b);
  return (s[Math.floor(0.9 * s.length)]! - s[Math.floor(0.1 * s.length)]!) / (2 * 1.2816);
}

export function fitParams(trips: SimTrip[]): EtaParams {
  const err = (l: SimTrip["legs"][number]) => Math.log(l.actualSeconds / l.durationSeconds);
  // Two legs of one trip share only the day's error, so their product averages to its variance.
  const pairs = trips.flatMap((t) =>
    t.legs.length > 1 ? [err(t.legs[0]!) * err(t.legs[1]!)] : [],
  );
  const mean = trips.flatMap((t) => t.legs.map(err)).reduce((n, x, _, a) => n + x / a.length, 0);
  const shared = Math.max(0, pairs.reduce((n, x) => n + x, 0) / pairs.length - mean ** 2);
  const round = (x: number) => Math.round(x * 1000) / 1000;

  const legSpread = (bucket: EtaBucket, level: TrafficLevel) => {
    const logsOf = (some: SimTrip[]) =>
      some.flatMap((t) => t.legs.filter((l) => trafficLevel(l) === level).map(err));
    const own = logsOf(trips.filter((t) => t.bucket === bucket));
    // Nights are never congested in the simulation: take that traffic from when it happens.
    const total = spreadOf(own.length >= 100 ? own : logsOf(trips));
    return round(Math.sqrt(Math.max(0, total ** 2 - shared)));
  };
  const leg = Object.fromEntries(
    BUCKETS.map((b) => [b, Object.fromEntries(TRAFFIC_LEVELS.map((l) => [l, legSpread(b, l)]))]),
  ) as EtaParams["leg"];
  const visits = trips.flatMap((t) =>
    t.visits.map((v) => Math.log(v.actualSeconds / (v.minutes * 60))),
  );
  return { leg, trip: round(Math.sqrt(shared)), visit: round(spreadOf(visits)) };
}
