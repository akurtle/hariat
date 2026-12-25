import type { ConstraintCheck, PlanInfeasible, TimelineStop, TripSolution } from "@hariat/shared";
import { getsOutAt, solve, type MustBroken, type Option, type SolveInput } from "./solve";

/**
 * Turns solver numbers into what the traveller reads: the timeline, a check per
 * constraint, and "why this route" sentences. Templates only: every number in
 * a sentence was computed above it, never written by a model.
 */

/** "4:52 pm" in the trip's local time. */
export function clock(ms: number, utcOffsetMinutes: number): string {
  const d = new Date(ms + utcOffsetMinutes * 60_000);
  const h = d.getUTCHours();
  const m = String(d.getUTCMinutes()).padStart(2, "0");
  return `${h % 12 || 12}:${m} ${h < 12 ? "am" : "pm"}`;
}

/** The next time the local clock reads "HH:MM" (today, or tomorrow if that's passed). */
export function nextClock(hhmm: string, nowMs: number, utcOffsetMinutes: number): number {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  const local = new Date(nowMs + utcOffsetMinutes * 60_000);
  let at =
    Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), h, m) -
    utcOffsetMinutes * 60_000;
  if (at <= nowMs) at += 24 * 60 * 60_000;
  return at;
}

const minutes = (ms: number) => ms / 60_000;
const list = (xs: string[]) =>
  xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`;

export function timelineOf(o: Option): TimelineStop[] {
  return o.timeline.map((e) => ({
    name: e.name,
    arriveAt: new Date(e.arriveMs).toISOString(),
    waitMinutes: e.waitMinutes,
    leaveAt: new Date(e.leaveMs).toISOString(),
    opening: e.opening,
  }));
}

export function checksFor(input: SolveInput, o: Option, tz: number): ConstraintCheck[] {
  const checks: ConstraintCheck[] = [];
  if (input.arriveBy) {
    const late = minutes(o.arriveMs - input.arriveBy.atMs);
    const spare = Math.floor(-late);
    checks.push({
      label: `Arrive by ${clock(input.arriveBy.atMs, tz)}`,
      strength: input.arriveBy.strength,
      status: late > 0 ? "missed" : "met",
      detail:
        late > 0
          ? `Arrives ${clock(o.arriveMs, tz)}, ${Math.ceil(late)} min late`
          : `Arrives ${clock(o.arriveMs, tz)}${spare > 0 ? `, ${spare} min to spare` : ", just in time"}`,
    });
  }
  if (input.maxDetour) {
    const limit = input.maxDetour.minutes;
    if (o.detourMinutes === null) {
      checks.push({
        label: `At most ${limit} min extra`,
        strength: input.maxDetour.strength,
        status: "unknown",
        detail: "A round trip has no direct route to compare with",
      });
    } else {
      const extra = Math.max(0, Math.round(o.detourMinutes));
      checks.push({
        label: `At most ${limit} min extra`,
        strength: input.maxDetour.strength,
        status: o.detourMinutes > limit ? "missed" : "met",
        detail: `Adds ${extra} min of travel over going straight there`,
      });
    }
  }
  if (input.openOnArrival !== "ignore") {
    const stops = o.timeline.filter((e) => e.opening !== null);
    const problems = stops.flatMap((e) =>
      e.opening === "closed"
        ? [`${e.name} is closed when you arrive`]
        : e.opening === "closes_during_visit"
          ? [`${e.name} closes during your visit`]
          : [],
    );
    const unknown = stops.filter((e) => e.opening === "unknown").map((e) => e.name);
    const waits = stops.filter((e) => e.waitMinutes > 0);
    checks.push({
      label: "Stops open when you arrive",
      strength: input.openOnArrival,
      // Unknown hours are never reported as met.
      status: problems.length ? "missed" : unknown.length ? "unknown" : "met",
      detail: problems.length
        ? problems.join("; ")
        : unknown.length
          ? `No opening hours for ${list(unknown)}`
          : stops.length === 0
            ? "No stops in between"
            : waits.length
              ? `Open after a short wait at ${list(waits.map((e) => e.name))}`
              : stops.length === 1
                ? "Open when you arrive"
                : `All ${stops.length} open when you arrive`,
    });
  }
  if (input.wheelchairParking !== "ignore") {
    const places = o.visits.filter((v) => getsOutAt(input, v)).map((v) => v.candidate);
    const without = places.filter((c) => c.wheelchairParking === false).map((c) => c.name);
    const unknown = places.filter((c) => c.wheelchairParking === undefined).map((c) => c.name);
    checks.push({
      label: "Wheelchair-accessible parking",
      strength: input.wheelchairParking,
      // No information is never reported as met.
      status: without.length ? "missed" : unknown.length ? "unknown" : "met",
      detail: without.length
        ? `No accessible parking at ${list(without)}`
        : unknown.length
          ? `No parking information for ${list(unknown)}`
          : places.length === 1
            ? "Accessible parking where you stop"
            : `Accessible parking at all ${places.length} places you stop`,
    });
  }
  return checks;
}

const BROKEN_PHRASE: Record<MustBroken, string> = {
  arrive_by: "arrive late",
  max_detour: "go over your detour limit",
  open_on_arrival: "reach a stop while it's closed",
  wheelchair_parking: "stop somewhere without accessible parking",
};

const stopVisit = (o: Option, stopIndex: number) => {
  const i = o.visits.findIndex((v) => v.stopIndex === stopIndex);
  return i < 0 ? undefined : { visit: o.visits[i]!, entry: o.timeline[i]! };
};

const better = (a: Option, b: Option) =>
  a.mustBroken.length - b.mustBroken.length || a.cost - b.cost || a.arriveMs - b.arriveMs;

/** "Why this route": the objective, then each choice the solver made, against its runner-up. */
export function reasonsFor(
  input: SolveInput,
  best: Option,
  all: Option[],
  considered: number,
  tz: number,
): string[] {
  const reasons: string[] = [];
  const objective = input.objective === "fewest_stops" ? "Fewest stops" : "Fastest";
  reasons.push(
    `${objective} of ${considered} option${considered === 1 ? "" : "s"} compared: arrives ${clock(best.arriveMs, tz)}.`,
  );

  input.stops.forEach((stop, stopIndex) => {
    if (stop.role !== "stop") return;
    const mine = stopVisit(best, stopIndex);

    if (!mine) {
      // An optional stop the solver left out: what keeping it would have cost.
      const withIt = all.filter((o) => stopVisit(o, stopIndex)).sort(better)[0];
      if (!withIt) reasons.push(`Left out ${stop.label}: there's no route through it.`);
      else if (input.objective === "fewest_stops")
        reasons.push(`Left out ${stop.label}: you asked for the fewest stops.`);
      else if (withIt.mustBroken.length)
        reasons.push(
          `Left out ${stop.label}: with it you'd ${BROKEN_PHRASE[withIt.mustBroken[0]!]}.`,
        );
      else
        reasons.push(
          `Left out ${stop.label}: it would add ${Math.round(minutes(withIt.arriveMs - best.arriveMs))} min.`,
        );
      return;
    }

    if (!stop.required) {
      const without = all.filter((o) => !stopVisit(o, stopIndex)).sort(better)[0];
      if (without) {
        const extra = Math.max(0, Math.round(minutes(best.arriveMs - without.arriveMs)));
        reasons.push(`Kept ${stop.label}: it only adds ${extra} min.`);
      }
    }

    if (stop.candidates.length > 1) {
      const name = mine.visit.candidate.name;
      // Places dropped for having no accessible parking, whoever the runner-up was.
      if (
        input.wheelchairParking !== "ignore" &&
        mine.visit.candidate.wheelchairParking !== false
      ) {
        const without = stop.candidates
          .filter((c) => c.wheelchairParking === false && c.ref !== mine.visit.candidate.ref)
          .map((c) => c.name);
        if (without.length)
          reasons.push(`Passed over ${list(without)}: no wheelchair-accessible parking.`);
      }
      const rival = all
        .filter((o) => {
          const v = stopVisit(o, stopIndex);
          return v && v.visit.candidate.ref !== mine.visit.candidate.ref;
        })
        .sort(better)[0];
      const rivalAt = rival && stopVisit(rival, stopIndex);
      if (!rival || !rivalAt) return;
      const other = rivalAt.visit.candidate.name;
      const closed =
        rivalAt.entry.opening === "closed" || rivalAt.entry.opening === "closes_during_visit";
      const sooner = Math.round(minutes(rival.arriveMs - best.arriveMs));
      if (closed && mine.entry.opening !== "closed")
        reasons.push(
          `Picked ${name} for ${stop.label}: ${other} would be closed when you got there.`,
        );
      else if (sooner >= 1)
        reasons.push(`Picked ${name} for ${stop.label}: ${sooner} min sooner than ${other}.`);
      else
        reasons.push(
          `Picked ${name} for ${stop.label}, of ${stop.candidates.length} nearby places compared.`,
        );
    }
  });

  if (input.order === "flexible") {
    const planOrder = (o: Option) =>
      o.visits.every((v, i) => i === 0 || v.stopIndex > o.visits[i - 1]!.stopIndex);
    if (!planOrder(best)) {
      const sameStops = (o: Option) =>
        o.visits.length === best.visits.length &&
        o.visits.every((v) => best.visits.some((b) => b.candidate.ref === v.candidate.ref));
      const listed = all.filter((o) => planOrder(o) && sameStops(o)).sort(better)[0];
      const saved = listed ? Math.round(minutes(listed.arriveMs - best.arriveMs)) : 0;
      reasons.push(
        saved >= 1
          ? `Changed the order of the stops: ${saved} min sooner than the order you gave.`
          : "Changed the order of the stops to fit what you asked for.",
      );
    }
  }

  for (const e of best.timeline) {
    if (e.waitMinutes > 0) reasons.push(`Waits ${e.waitMinutes} min at ${e.name} for it to open.`);
  }
  return reasons;
}

export function solutionOf(
  input: SolveInput,
  final: Option,
  reasons: string[],
  considered: number,
  tz: number,
): TripSolution {
  return {
    objective: input.objective,
    timeline: timelineOf(final),
    checks: checksFor(input, final, tz),
    reasons,
    skipped: final.skipped.map((i) => input.stops[i]!.label),
    considered,
  };
}

/** Round up to the next 5 minutes, for a deadline people would say out loud. */
const roundUp5 = (ms: number) => Math.ceil(ms / 300_000) * 300_000;

/**
 * Why nothing fits, and what to relax. Each option is checked by solving again
 * with that one change, so it's only offered when it really works.
 */
export function infeasibleOf(
  input: SolveInput,
  nearest: Option | null,
  all: Option[],
  tz: number,
): PlanInfeasible {
  const reasons: string[] = [];
  if (!nearest) {
    reasons.push("There's no route that connects all of these places.");
    return { reasons, options: [] };
  }
  for (const broken of nearest.mustBroken) {
    if (broken === "arrive_by" && input.arriveBy) {
      const earliest = Math.min(...all.map((o) => o.arriveMs));
      reasons.push(
        `The earliest you can arrive is ${clock(earliest, tz)}, after ${clock(input.arriveBy.atMs, tz)}.`,
      );
    }
    if (broken === "max_detour" && input.maxDetour) {
      const least = Math.min(...all.map((o) => o.detourMinutes ?? Infinity));
      reasons.push(
        `The smallest detour is ${Math.round(least)} min, over your ${input.maxDetour.minutes} min limit.`,
      );
    }
    if (broken === "open_on_arrival") {
      const closed = nearest.timeline
        .filter((e) => e.opening === "closed" || e.opening === "closes_during_visit")
        .map((e) => e.name);
      reasons.push(`${list(closed)} wouldn't be open when you got there.`);
    }
    if (broken === "wheelchair_parking") {
      const without = nearest.visits
        .filter((v) => getsOutAt(input, v) && v.candidate.wheelchairParking === false)
        .map((v) => v.candidate.name);
      reasons.push(`${list(without)} has no wheelchair-accessible parking.`);
    }
  }

  const options: PlanInfeasible["options"] = [];
  const attempt = (change: Partial<SolveInput>) => {
    const r = solve({ ...input, ...change, maxOptions: 5_000 });
    return r.status === "solved" ? r.best : null;
  };

  if (input.arriveBy?.strength === "must") {
    const b = attempt({ arriveBy: { ...input.arriveBy, strength: "prefer" } });
    if (b && b.mustBroken.length === 0) {
      const at = clock(roundUp5(b.arriveMs), tz);
      options.push({
        label: `Arrive by ${at} instead`,
        message: `Change the deadline: arrive by ${at} instead of ${clock(input.arriveBy.atMs, tz)}.`,
      });
    }
  }
  if (input.maxDetour?.strength === "must") {
    const b = attempt({ maxDetour: { ...input.maxDetour, strength: "prefer" } });
    if (b && b.detourMinutes !== null) {
      const n = Math.max(input.maxDetour.minutes + 1, Math.ceil(b.detourMinutes));
      options.push({
        label: `Allow ${n} min of detour`,
        message: `Allow up to ${n} minutes of detour.`,
      });
    }
  }
  if (input.openOnArrival === "must" && attempt({ openOnArrival: "prefer" })) {
    options.push({
      label: "Go even if a stop is closed",
      message: "It's fine if a stop is closed when I get there; plan it anyway.",
    });
  }
  if (input.wheelchairParking === "must" && attempt({ wheelchairParking: "prefer" })) {
    options.push({
      label: "Go even without accessible parking",
      message: "It's fine if a place has no wheelchair-accessible parking; plan it anyway.",
    });
  }
  input.stops.forEach((stop, i) => {
    if (stop.role !== "stop" || !stop.required) return;
    const stops = input.stops.filter((_, j) => j !== i);
    const rules = input.rules.filter((r) => r.before !== stop.slot && r.after !== stop.slot);
    const b = attempt({ stops, rules });
    if (b) {
      options.push({
        label: `Skip ${stop.label} (arrive ${clock(b.arriveMs, tz)})`,
        message: `Skip ${stop.label}.`,
      });
    }
  });
  return { reasons, options: options.slice(0, 4) };
}
