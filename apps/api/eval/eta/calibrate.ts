import { forecastEta, type EtaParams } from "@hariat/shared";
import type { SimTrip } from "./simulate";

/** Fitted on one seed, tested on another. */
export const FIT = { trips: 20_000, seed: "eta-fit-1" } as const;
export const HELD_OUT = { trips: 1_000, seed: "eta-held-out-1" } as const;

/** The share of simulated trips that arrive inside p10 to p90 (0.8 is right), and before p10. */
export function coverage(trips: SimTrip[], params?: EtaParams) {
  let inside = 0;
  let early = 0;
  trips.forEach((t, n) => {
    const eta = forecastEta(
      {
        legs: t.legs,
        dwellMinutes: t.visits.map((v) => v.minutes),
        mode: "drive",
        departAt: t.departAt,
        utcOffsetMinutes: 0,
        seed: String(n),
      },
      params,
    )!;
    const seconds = [...t.legs, ...t.visits].reduce((s, x) => s + x.actualSeconds, 0);
    const at = t.departAt + seconds * 1000;
    if (at < Date.parse(eta.p10)) early++;
    else if (at <= Date.parse(eta.p90)) inside++;
  });
  return { inside: inside / trips.length, early: early / trips.length };
}
