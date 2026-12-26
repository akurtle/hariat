import {
  formatMoney,
  type ConstraintCheck,
  type PlanInfeasible,
  type TimelineStop,
  type TripSolution,
} from "@hariat/shared";
import { budgetStatus, isShopping, moneyRange, spendOf, type RouteTolls } from "./budget";
import {
  accessibilityGaps,
  requirementAt,
  solve,
  type Compared,
  type MustBroken,
  type Option,
  type SolveInput,
  type SolverCandidate,
} from "./solve";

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
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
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

/** The budget check: what the price ranges and tolls add up to, and what couldn't be counted. */
function budgetCheck(input: SolveInput, o: Option, route?: RouteTolls): ConstraintCheck | null {
  const budget = input.budget;
  const spend = spendOf(input, o.visits, route);
  if (!budget || !spend) return null;
  const cur = budget.currency;
  const limit = formatMoney(budget.amount, cur);
  const party = budget.people > 1 ? ` for ${budget.people}` : "";
  const status = budgetStatus(budget, spend);
  const total = moneyRange(spend.low, spend.high, cur);
  const priced = spend.counted.length
    ? `${total}${party} at ${list(spend.counted)}`
    : spend.tolls?.kind === "priced"
      ? `${total} in tolls`
      : null;
  const parts: string[] = [];
  // "over" and "maybe" need something priced, so `priced` is set for them.
  if (priced)
    parts.push(
      status === "over"
        ? `${priced}, over ${limit}`
        : status === "maybe"
          ? `${priced}: could go over ${limit}`
          : priced,
    );
  if (spend.unknown.length) parts.push(`no prices for ${list(spend.unknown)}`);
  if (parts.length === 0) parts.push("nothing with a price on this trip");
  if (spend.tolls?.kind === "none") parts.push("no tolls");
  if (spend.tolls?.kind === "priced" && spend.counted.length)
    parts.push(`includes ${formatMoney(spend.tolls.amount, cur)} in tolls`);
  if (spend.tolls?.kind === "unpriced") parts.push("tolls with no price");
  if (spend.notCounted.length) parts.push(`not counting what you buy at ${list(spend.notCounted)}`);
  return {
    label: `Spend at most ${limit}${party}`,
    strength: budget.strength,
    // A total that could go over, or has parts with no price, is never reported as met.
    status: status === "over" ? "missed" : status === "within" ? "met" : "unknown",
    detail: cap(parts.join("; ")),
  };
}

export function checksFor(
  input: SolveInput,
  o: Option,
  tz: number,
  route?: RouteTolls,
): ConstraintCheck[] {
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
  for (const req of input.requirements) {
    const at = requirementAt(input, req, o.visits);
    const names = (has: boolean | undefined) =>
      at.filter((a) => a.has === has).map((a) => a.visit.candidate.name);
    const without = names(false);
    const unknown = names(undefined);
    checks.push({
      label: req.label,
      strength: req.strength,
      // No information is never reported as met.
      status: without.length ? "missed" : unknown.length ? "unknown" : "met",
      detail: without.length
        ? `Not at ${list(without)}`
        : unknown.length
          ? `No information for ${list(unknown)}`
          : at.length === 0
            ? "No stop it applies to"
            : `At ${list(names(true))}`,
    });
  }
  const budget = budgetCheck(input, o, route);
  if (budget) checks.push(budget);
  return checks;
}

const BROKEN_PHRASE: Partial<Record<MustBroken, string>> = {
  arrive_by: "arrive late",
  max_detour: "go over your detour limit",
  open_on_arrival: "reach a stop while it's closed",
  budget: "go over your budget",
};

/** "With it you'd …": the constraint a must broke, in words. */
const brokenPhrase = (input: SolveInput, b: MustBroken) =>
  BROKEN_PHRASE[b] ??
  `stop somewhere without ${input.requirements.find((r) => r.id === b)?.noun ?? "what you asked for"}`;

const stopVisit = (o: Option, stopIndex: number) => {
  const i = o.visits.findIndex((v) => v.stopIndex === stopIndex);
  return i < 0 ? undefined : { visit: o.visits[i]!, entry: o.timeline[i]! };
};

const better = (a: Option, b: Option) =>
  a.mustBroken.length - b.mustBroken.length || a.cost - b.cost || a.arriveMs - b.arriveMs;

/** "2.1 km", to a tenth. */
const km = (m: number) => `${(Math.round(m / 100) / 10).toFixed(1)} km`;

/**
 * The first reasons: what the objective chose, and what it cost against the fastest
 * option (and, for balanced, the shortest), so a slower route says why it's slower.
 */
function objectiveReasons(
  input: SolveInput,
  best: Option,
  all: Option[],
  compared: Compared,
  tz: number,
): string[] {
  const { considered, truncated } = compared;
  // Capped: the best of those compared, and the traveller is told there were others.
  const of = truncated
    ? `of the ${considered} options compared (there were more than I could check)`
    : `of ${considered} option${considered === 1 ? "" : "s"} compared`;
  const arrives = `arrives ${clock(best.arriveMs, tz)}`;
  const feasible = all.filter((o) => o.mustBroken.length === 0);
  const fastest = [...feasible].sort((a, b) => a.arriveMs - b.arriveMs || a.cost - b.cost)[0];
  const shortest = [...feasible].sort((a, b) => a.meters - b.meters || a.cost - b.cost)[0];
  const sooner = (o?: Option) => (o ? Math.round(minutes(best.arriveMs - o.arriveMs)) : 0);
  switch (input.objective) {
    case "fewest_stops":
      return [`Fewest stops ${of}: ${arrives}.`];
    case "lowest_fuel": {
      const out = [`Least driving ${of}: ${km(best.meters)}, ${arrives}.`];
      if (fastest && sooner(fastest) >= 1 && fastest.meters - best.meters >= 100)
        out.push(
          `The fastest option arrives ${sooner(fastest)} min sooner but drives ${km(fastest.meters - best.meters)} more.`,
        );
      return out;
    }
    case "accessible": {
      const out = [`Most accessible ${of}: ${arrives}.`];
      if (
        fastest &&
        sooner(fastest) >= 1 &&
        accessibilityGaps(input, fastest.visits) > accessibilityGaps(input, best.visits)
      )
        out.push(
          `The fastest option arrives ${sooner(fastest)} min sooner, at places Google lists as less accessible.`,
        );
      return out;
    }
    case "balanced": {
      const out = [`Balances time and distance ${of}: ${km(best.meters)}, ${arrives}.`];
      if (fastest && sooner(fastest) >= 1 && fastest.meters - best.meters >= 100)
        out.push(
          `${sooner(fastest)} min slower than the fastest option, with ${km(fastest.meters - best.meters)} less driving.`,
        );
      const quicker = shortest ? Math.round(minutes(shortest.arriveMs - best.arriveMs)) : 0;
      if (shortest && quicker >= 1 && best.meters - shortest.meters >= 100)
        out.push(
          `${quicker} min sooner than the shortest option, for ${km(best.meters - shortest.meters)} more driving.`,
        );
      return out;
    }
    default:
      return [`Fastest ${of}: ${arrives}.`];
  }
}

/** "Why this route": the objective, then each choice the solver made, against its runner-up. */
export function reasonsFor(
  input: SolveInput,
  best: Option,
  all: Option[],
  compared: Compared,
  tz: number,
): string[] {
  const reasons: string[] = [];
  reasons.push(...objectiveReasons(input, best, all, compared, tz));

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
          `Left out ${stop.label}: with it you'd ${brokenPhrase(input, withIt.mustBroken[0]!)}.`,
        );
      else if (input.objective === "lowest_fuel" && withIt.meters - best.meters >= 100)
        reasons.push(
          `Left out ${stop.label}: it adds ${km(withIt.meters - best.meters)} of driving.`,
        );
      else if (
        input.objective === "accessible" &&
        accessibilityGaps(input, withIt.visits) > accessibilityGaps(input, best.visits)
      )
        reasons.push(`Left out ${stop.label}: Google doesn't list it as wheelchair accessible.`);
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
        reasons.push(
          input.objective === "lowest_fuel"
            ? `Kept ${stop.label}: it adds ${km(Math.max(0, best.meters - without.meters))} of driving.`
            : `Kept ${stop.label}: it only adds ${extra} min.`,
        );
      }
    }

    if (stop.candidates.length > 1) {
      const name = mine.visit.candidate.name;
      // Places dropped for lacking what was asked for, whoever the runner-up was.
      for (const req of input.requirements) {
        if (!req.appliesTo(stop) || req.has(mine.visit.candidate) === false) continue;
        const without = stop.candidates
          .filter((c) => req.has(c) === false && c.ref !== mine.visit.candidate.ref)
          .map((c) => c.name);
        if (without.length) reasons.push(`Passed over ${list(without)}: no ${req.noun}.`);
      }
      // Places whose price alone is over the budget, when the one picked isn't.
      const b = input.budget;
      if (b && !isShopping(stop.kind)) {
        const minimum = (c: SolverCandidate) =>
          c.price && (c.price.currency === null || c.price.currency === b.currency)
            ? c.price.low * b.people
            : 0;
        if (minimum(mine.visit.candidate) <= b.amount) {
          const pricey = stop.candidates.filter(
            (c) => c.ref !== mine.visit.candidate.ref && minimum(c) > b.amount,
          );
          if (pricey.length)
            reasons.push(
              `Passed over ${list(pricey.map((c) => c.name))}: more than your ${formatMoney(b.amount, b.currency)} budget by itself.`,
            );
        }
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
      const overWith = (o: Option) => {
        const s = input.budget && spendOf(input, o.visits);
        return !!s && budgetStatus(input.budget!, s) === "over";
      };
      const lessDriving = rival.meters - best.meters;
      if (overWith(rival) && !overWith(best))
        reasons.push(
          `Picked ${name} for ${stop.label}: with ${other} the trip would go over your budget.`,
        );
      else if (input.objective === "lowest_fuel" && lessDriving >= 100)
        reasons.push(
          `Picked ${name} for ${stop.label}: ${km(lessDriving)} less driving than ${other}.`,
        );
      else if (
        input.objective === "accessible" &&
        accessibilityGaps(input, rival.visits) > accessibilityGaps(input, best.visits)
      )
        reasons.push(
          `Picked ${name} for ${stop.label}: Google lists more wheelchair access there than at ${other}.`,
        );
      else if (closed && mine.entry.opening !== "closed")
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
      const shorter = listed ? listed.meters - best.meters : 0;
      reasons.push(
        input.objective === "lowest_fuel" && shorter >= 100
          ? `Changed the order of the stops: ${km(shorter)} less driving than the order you gave.`
          : saved >= 1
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
  compared: Compared,
  tz: number,
  /** The final route's tolls, for the budget; absent before the route is computed. */
  route?: RouteTolls,
): TripSolution {
  return {
    objective: input.objective,
    timeline: timelineOf(final),
    checks: checksFor(input, final, tz, route),
    reasons,
    skipped: final.skipped.map((i) => input.stops[i]!.label),
    considered: compared.considered,
  };
}

/** Round up to the next 5 minutes, for a deadline people would say out loud. */
const roundUp5 = (ms: number) => Math.ceil(ms / 300_000) * 300_000;

/** Each relaxed plan is solved again, so its search is capped lower than the first one. */
const RELAX_MAX_OPTIONS = 5_000;
/** Ways out offered at once: enough to choose from without reading a list. */
const RELAX_OPTIONS_SHOWN = 4;

/**
 * Why nothing fits, and what to relax. Each option is checked by solving again
 * with that one change, so it's only offered when it really works.
 */
export function infeasibleOf(
  input: SolveInput,
  nearest: Option | null,
  all: Option[],
  tz: number,
  /** The search was capped, so an option nobody checked might have worked. */
  truncated = false,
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
    if (broken === "budget" && input.budget) {
      const b = input.budget;
      const cheapest = Math.min(...all.map((o) => spendOf(input, o.visits)?.low ?? Infinity));
      reasons.push(
        `Even the cheapest choice of places comes to ${formatMoney(Math.round(cheapest), b.currency)}${b.people > 1 ? ` for ${b.people}` : ""}, over your ${formatMoney(b.amount, b.currency)}.`,
      );
    }
    const req = input.requirements.find((r) => r.id === broken);
    if (req) {
      const without = requirementAt(input, req, nearest.visits)
        .filter((a) => a.has === false)
        .map((a) => a.visit.candidate.name);
      reasons.push(`No ${req.noun} at ${list(without)}.`);
    }
  }

  if (truncated) reasons.push("There were more combinations than I could check.");

  const options: PlanInfeasible["options"] = [];
  const attempt = (change: Partial<SolveInput>) => {
    const r = solve({ ...input, ...change, maxOptions: RELAX_MAX_OPTIONS });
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
  for (const req of input.requirements) {
    if (req.strength !== "must") continue;
    const relaxed = input.requirements.map((r) =>
      r === req ? { ...r, strength: "prefer" as const } : r,
    );
    if (attempt({ requirements: relaxed })) options.push(req.relax);
  }
  if (input.budget?.strength === "must") {
    const budget = input.budget;
    // The smallest raise that fits some option breaking nothing else: enough for its whole
    // range when it has a top, else for its low end, rounded up to 5.
    const need = Math.min(
      ...all
        .filter((o) => o.mustBroken.every((b) => b === "budget"))
        .map((o) => {
          const s = spendOf(input, o.visits)!;
          return Math.ceil((s.high === Infinity ? s.low : s.high) / 5) * 5;
        }),
    );
    if (Number.isFinite(need)) {
      const amount = Math.max(budget.amount + 1, need);
      if (attempt({ budget: { ...budget, amount } })) {
        const party = budget.people > 1 ? ` for ${budget.people}` : "";
        const at = formatMoney(amount, budget.currency);
        options.push({
          label: `Raise the budget to ${at}${party}`,
          message: `My budget can go up to ${at}${party}.`,
        });
      }
    }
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
  return { reasons, options: options.slice(0, RELAX_OPTIONS_SHOWN) };
}
