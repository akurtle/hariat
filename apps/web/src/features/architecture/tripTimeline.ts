// A made-up drive through trip mode, played by the same rules as useTripRun:
// re-route at the start, on a timer, at each stop, and when off the route (no
// sooner than minGap after the last one). Each of those restarts the timer.
// The drive (when you stray, when you reach a stop) is invented; the rules aren't.

export interface TimelineRules {
  /** Re-route timer (config.trips.rerouteMs), in seconds. */
  rerouteS: number;
  /** Least gap before an off-route re-route (config.trips.offRoute.minGapMs), in seconds. */
  minGapS: number;
  /** Misses in a row before you count as off route (config.trips.offRoute.fixes). */
  fixesNeeded: number;
}

export interface TimelineScript {
  durationS: number;
  /** A GPS fix every this many seconds. */
  fixEveryS: number;
  /** Fixes from here until `rejoinS` are off the line. */
  strayS: number;
  rejoinS: number;
  /** When the next stop is reached. */
  stopS: number;
}

export type RerouteWhy = "start" | "timer" | "off-route" | "stop";

export interface Timeline {
  fixes: { t: number; miss: boolean }[];
  /** When trip mode decided you were off the route. */
  offRouteAt: number[];
  stops: number[];
  reroutes: { t: number; why: RerouteWhy; sinceLastS: number | null }[];
}

export function simulateTripMode(rules: TimelineRules, script: TimelineScript): Timeline {
  const fixes: Timeline["fixes"] = [];
  for (let t = 0; t <= script.durationS; t += script.fixEveryS) {
    fixes.push({ t, miss: t >= script.strayS && t < script.rejoinS });
  }

  const offRouteAt: number[] = [];
  let run = 0;
  for (const fix of fixes) {
    run = fix.miss ? run + 1 : 0;
    // Flagged once per detour, on the fix that makes it `fixesNeeded` in a row.
    if (run === rules.fixesNeeded) offRouteAt.push(fix.t);
  }

  // Things that ask for a re-route now, in time order. The timer is worked out as we go.
  const triggers: { t: number; why: RerouteWhy }[] = [
    { t: 0, why: "start" as const },
    ...offRouteAt.map((t) => ({ t, why: "off-route" as const })),
    { t: script.stopS, why: "stop" as const },
  ].sort((a, b) => a.t - b.t);

  const reroutes: Timeline["reroutes"] = [];
  let last: number | null = null;
  const fire = (t: number, why: RerouteWhy) => {
    reroutes.push({ t, why, sinceLastS: last === null ? null : t - last });
    last = t;
  };
  for (const trig of triggers) {
    // Timer re-routes that come due before this trigger.
    while (last !== null && last + rules.rerouteS <= trig.t) fire(last + rules.rerouteS, "timer");
    const at =
      trig.why === "off-route" && last !== null ? Math.max(trig.t, last + rules.minGapS) : trig.t;
    fire(at, trig.why);
  }
  while (last !== null && last + rules.rerouteS <= script.durationS) {
    fire(last + rules.rerouteS, "timer");
  }

  return {
    fixes,
    offRouteAt,
    stops: [script.stopS],
    reroutes: reroutes.filter((r) => r.t <= script.durationS),
  };
}
