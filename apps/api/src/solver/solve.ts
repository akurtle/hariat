import type {
  EvConnector,
  FuelType,
  OpeningStatus,
  PlaceHours,
  PlacePrice,
  StopKind,
  Strength,
  TripObjective,
} from "@hariat/shared";
import { budgetStatus, spendOf, type Budget } from "./budget";
import { checkOpening } from "./hours";
import { ACCESSIBILITY } from "./requirements";

/**
 * The trip solver: picks which candidate fills each category stop, which
 * optional stops to keep, and the visiting order, under the plan's constraints.
 * Pure and deterministic: every number here is computed, none comes from a model.
 */

export interface SolverCandidate {
  ref: string;
  name: string;
  hours?: PlaceHours;
  /** Wheelchair-accessible parking; absent when the provider doesn't say. */
  wheelchairParking?: boolean;
  /** Wheelchair-accessible entrance; absent when the provider doesn't say. */
  wheelchairEntrance?: boolean;
  /** Fuels sold and EV plugs; absent when unknown. */
  fuelTypes?: FuelType[];
  evConnectors?: EvConnector[];
  /** Price range per person; absent when unknown. */
  price?: PlacePrice;
}

export type RequirementId =
  "wheelchair_parking" | "wheelchair_entrance" | "fuel_type" | "ev_connector";

/** A fact a place must (or should) have, checked at the stops it applies to. */
export interface PlaceRequirement {
  id: RequirementId;
  strength: Strength;
  /** On the card: "Wheelchair-accessible parking", "Sells diesel", "CCS1 charging". */
  label: string;
  /** In sentences: "no diesel", "without CCS1 charging". */
  noun: string;
  appliesTo: (stop: SolverStop) => boolean;
  /** What the place data says; undefined when the provider didn't say. */
  has: (place: SolverCandidate) => boolean | undefined;
  /** Offered when it's a must and nothing fits. */
  relax: { label: string; message: string };
}

export interface SolverStop {
  slot: string;
  role: "origin" | "stop" | "destination";
  /** What was asked for, for messages: "coffee", "Avalon Mall". */
  label: string;
  required: boolean;
  dwellMinutes: number;
  /** The kind of stop in between ("fuel"); null for the start, destination and named stops. */
  kind?: StopKind | null;
  /** One for fixed places; several for a category stop (the solver picks). */
  candidates: SolverCandidate[];
}

export interface Leg {
  seconds: number;
  meters: number;
}

export interface SolveInput {
  /** In plan order: origin first, destination last. */
  stops: SolverStop[];
  order: "fixed" | "flexible";
  rules: { before: string; after: string }[];
  arriveBy: { atMs: number; strength: Strength } | null;
  maxDetour: { minutes: number; strength: Strength } | null;
  openOnArrival: "must" | "prefer" | "ignore";
  /** Facts places must or should have: accessible parking, a fuel, an EV plug. */
  requirements: PlaceRequirement[];
  /** Most the trip should cost; null when they didn't say. */
  budget: Budget | null;
  objective: TripObjective;
  departMs: number;
  maxWaitMinutes: number;
  /** Travel between two places; null when there's no route. */
  travel: (fromRef: string, toRef: string) => Leg | null;
  /** Stop searching after this many complete options (keeps the worst case bounded). */
  maxOptions?: number;
}

/** Soft-constraint costs, in minutes of travel they're worth. See DECISIONS.md 26. */
export const PENALTY = {
  latePerMinute: 3,
  detourPerMinute: 2,
  closed: 60,
  closesDuringVisit: 30,
  /** No hours to check: a place with known hours wins a near tie. */
  unknownHours: 10,
  /** "If there's time": kept unless it breaks a must or costs over an hour. */
  skippedOptional: 60,
  /** A place known to lack what a prefer asks for (parking, a fuel, a plug). */
  missingRequirement: 45,
  /** The provider doesn't say: a place known to have it wins a near tie. */
  unknownRequirement: 10,
  /** Even the low end of the price ranges is over a "prefer" budget. */
  overBudget: 45,
  /** The high end is over the budget, or a place has no price: a sure fit wins a near tie. */
  maybeOverBudget: 10,
} as const;

export interface Visit {
  stopIndex: number;
  candidate: SolverCandidate;
}

export interface TimelineEntry {
  name: string;
  arriveMs: number;
  waitMinutes: number;
  leaveMs: number;
  opening: OpeningStatus | null;
}

export type MustBroken = "arrive_by" | "max_detour" | "open_on_arrival" | "budget" | RequirementId;

/** The visits a requirement applies to, with what the place data says. */
export function requirementAt(input: SolveInput, req: PlaceRequirement, visits: Visit[]) {
  return visits
    .filter((v) => req.appliesTo(input.stops[v.stopIndex]!))
    .map((v) => ({ visit: v, has: req.has(v.candidate) }));
}

export interface Option {
  visits: Visit[];
  skipped: number[];
  timeline: TimelineEntry[];
  legs: Leg[];
  travelSeconds: number;
  meters: number;
  arriveMs: number;
  detourMinutes: number | null;
  mustBroken: MustBroken[];
  penalty: number;
  cost: number;
}

/** How much was compared, and whether the cap stopped the search before it saw everything. */
export interface Compared {
  considered: number;
  truncated: boolean;
}

export type SolveResult = Compared & { all: Option[] } & (
    { status: "solved"; best: Option } | { status: "infeasible"; nearest: Option | null }
  );

const minutes = (ms: number) => ms / 60_000;

/** Walks the visits with the given legs: arrival, waiting for opening, visit, departure. */
export function buildTimeline(input: SolveInput, visits: Visit[], legs: Leg[]): TimelineEntry[] {
  let t = input.departMs;
  return visits.map((v, i) => {
    const stop = input.stops[v.stopIndex]!;
    if (i > 0) t += legs[i - 1]!.seconds * 1000;
    if (stop.role !== "stop") {
      return { name: v.candidate.name, arriveMs: t, waitMinutes: 0, leaveMs: t, opening: null };
    }
    const waitAllowed = input.openOnArrival === "ignore" ? 0 : input.maxWaitMinutes;
    const check = checkOpening(v.candidate.hours, t, stop.dwellMinutes, waitAllowed);
    const wait = check.status === "opens_later" ? check.waitMinutes : 0;
    const arriveMs = t;
    t += (wait + stop.dwellMinutes) * 60_000;
    return {
      name: v.candidate.name,
      arriveMs,
      waitMinutes: wait,
      leaveMs: t,
      opening: check.status,
    };
  });
}

/** Scores one complete sequence of visits travelled with these legs. */
export function evaluate(
  input: SolveInput,
  visits: Visit[],
  legs: Leg[],
  skipped: number[],
): Option {
  const timeline = buildTimeline(input, visits, legs);
  const arriveMs = timeline.at(-1)!.arriveMs;
  const travelSeconds = legs.reduce((n, l) => n + l.seconds, 0);
  const meters = legs.reduce((n, l) => n + l.meters, 0);

  const origin = visits[0]!.candidate.ref;
  const destination = visits.at(-1)!.candidate.ref;
  const direct = origin === destination ? null : input.travel(origin, destination);
  const detourMinutes = direct ? (travelSeconds - direct.seconds) / 60 : null;

  const mustBroken: MustBroken[] = [];
  let penalty = 0;

  if (input.arriveBy) {
    const late = minutes(arriveMs - input.arriveBy.atMs);
    if (late > 0) {
      if (input.arriveBy.strength === "must") mustBroken.push("arrive_by");
      else penalty += late * PENALTY.latePerMinute;
    }
  }
  if (input.maxDetour && detourMinutes !== null) {
    const over = detourMinutes - input.maxDetour.minutes;
    if (over > 0) {
      if (input.maxDetour.strength === "must") mustBroken.push("max_detour");
      else penalty += over * PENALTY.detourPerMinute;
    }
  }
  if (input.openOnArrival !== "ignore") {
    for (const e of timeline) {
      if (e.opening === "unknown") penalty += PENALTY.unknownHours;
      if (e.opening !== "closed" && e.opening !== "closes_during_visit") continue;
      if (input.openOnArrival === "must") {
        if (!mustBroken.includes("open_on_arrival")) mustBroken.push("open_on_arrival");
      } else {
        penalty += e.opening === "closed" ? PENALTY.closed : PENALTY.closesDuringVisit;
      }
    }
  }
  for (const req of input.requirements) {
    for (const { has } of requirementAt(input, req, visits)) {
      // Unknown isn't a broken must: many places have no data, and the check says so.
      if (has === undefined) penalty += PENALTY.unknownRequirement;
      else if (!has) {
        if (req.strength === "prefer") penalty += PENALTY.missingRequirement;
        else if (!mustBroken.includes(req.id)) mustBroken.push(req.id);
      }
    }
  }
  const spend = spendOf(input, visits);
  if (input.budget && spend) {
    // Like unknown hours: "might go over" or "no price" is never a broken must.
    const status = budgetStatus(input.budget, spend);
    if (status === "over") {
      if (input.budget.strength === "must") mustBroken.push("budget");
      else penalty += PENALTY.overBudget;
    } else if (status === "maybe") penalty += PENALTY.maybeOverBudget;
    penalty += spend.unknown.length * PENALTY.maybeOverBudget;
  }
  // Objectives that don't aim to drop stops keep an optional one unless it costs a lot.
  if (input.objective !== "fewest_stops" && input.objective !== "lowest_fuel") {
    penalty += skipped.length * PENALTY.skippedOptional;
  }

  const elapsed = minutes(arriveMs - input.departMs);
  return {
    visits,
    skipped,
    timeline,
    legs,
    travelSeconds,
    meters,
    arriveMs,
    detourMinutes,
    mustBroken,
    penalty,
    cost: metricOf(input, visits, elapsed, meters) + penalty,
  };
}

/**
 * What the objective ranks by, in minutes. The lexicographic ones (fewest stops, lowest
 * fuel, accessible) put their own measure first, worth 1000 a unit, and time breaks ties.
 * Balanced starts as the time and is re-scored once every option is known (solve()).
 */
function metricOf(input: SolveInput, visits: Visit[], elapsed: number, meters: number): number {
  switch (input.objective) {
    case "fewest_stops":
      return (visits.length - 2) * 1000 + elapsed;
    case "lowest_fuel":
      // Distance stands in for fuel; to the nearest 100 m, so near-equal drives tie.
      return Math.round(meters / 100) * 1000 + elapsed;
    case "accessible":
      return accessibilityGaps(input, visits) * 1000 + elapsed;
    default:
      return elapsed;
  }
}

/**
 * How far the visited places fall short of accessible: 2 for each feature Google says
 * is missing (an entrance, parking), 1 for each it doesn't say. 0 is fully accessible.
 */
export function accessibilityGaps(input: SolveInput, visits: Visit[]): number {
  let gaps = 0;
  for (const req of input.requirements) {
    if (!ACCESSIBILITY.includes(req.id)) continue;
    for (const { has } of requirementAt(input, req, visits)) {
      gaps += has === false ? 2 : has === undefined ? 1 : 0;
    }
  }
  return gaps;
}

/**
 * Balanced: time and distance weighted equally, each against the best any option
 * achieves, so 10% more driving costs as much as 10% more time. In minutes.
 */
function balance(input: SolveInput, all: Option[]) {
  if (all.length === 0) return;
  const elapsed = (o: Option) => minutes(o.arriveMs - input.departMs);
  const minTime = Math.min(...all.map(elapsed));
  const minMeters = Math.min(...all.map((o) => o.meters));
  for (const o of all) {
    const distance = minMeters > 0 ? minTime * (o.meters / minMeters) : elapsed(o);
    o.cost = (elapsed(o) + distance) / 2 + o.penalty;
  }
}

/** Legs between consecutive visits from the travel table; null if any pair has no route. */
function legsFor(input: SolveInput, visits: Visit[]): Leg[] | null {
  const legs: Leg[] = [];
  for (let i = 1; i < visits.length; i++) {
    const leg = input.travel(visits[i - 1]!.candidate.ref, visits[i]!.candidate.ref);
    if (!leg) return null;
    legs.push(leg);
  }
  return legs;
}

/** Every allowed visiting order of `included` (stop indices), respecting the order rules. */
function* orders(input: SolveInput, included: number[]): Generator<number[]> {
  if (input.order === "fixed") {
    yield included;
    return;
  }
  const slotOf = (i: number) => input.stops[i]!.slot;
  const inSet = new Set(included.map(slotOf));
  const rules = input.rules.filter((r) => inSet.has(r.before) && inSet.has(r.after));
  const placed: number[] = [];
  const used = new Set<number>();
  function* walk(): Generator<number[]> {
    if (placed.length === included.length) {
      yield [...placed];
      return;
    }
    for (const i of included) {
      if (used.has(i)) continue;
      const blocked = rules.some(
        (r) => r.after === slotOf(i) && !placed.some((p) => slotOf(p) === r.before),
      );
      if (blocked) continue;
      used.add(i);
      placed.push(i);
      yield* walk();
      placed.pop();
      used.delete(i);
    }
  }
  yield* walk();
}

/** Every way to fill the ordered stops with one candidate each. */
function* fillings(input: SolveInput, order: number[]): Generator<Visit[]> {
  const stops = input.stops;
  const first = { stopIndex: 0, candidate: stops[0]!.candidates[0]! };
  const lastIndex = stops.length - 1;
  const last = { stopIndex: lastIndex, candidate: stops[lastIndex]!.candidates[0]! };
  const picked: Visit[] = [];
  function* walk(k: number): Generator<Visit[]> {
    if (k === order.length) {
      yield [first, ...picked, last];
      return;
    }
    const stopIndex = order[k]!;
    for (const candidate of stops[stopIndex]!.candidates) {
      picked.push({ stopIndex, candidate });
      yield* walk(k + 1);
      picked.pop();
    }
  }
  yield* walk(0);
}

/** Default cap on the complete options compared. */
const MAX_OPTIONS = 50_000;

const bitCount = (n: number) => n.toString(2).replaceAll("0", "").length;

/**
 * Exhaustive search over optional-stop subsets × orders × candidates. Plans are
 * small (≤ 8 stops in between, a few candidates each), so this finishes in
 * milliseconds; maxOptions caps the rare large case and marks it truncated. The cap is
 * shared between the ways to keep or skip the optional stops, smallest first, and what one
 * doesn't use goes to the rest: a capped search has still tried keeping each stop.
 */
export function solve(input: SolveInput): SolveResult {
  const cap = input.maxOptions ?? MAX_OPTIONS;
  const middle = input.stops.map((s, i) => ({ s, i })).filter(({ s }) => s.role === "stop");
  const optional = middle.filter(({ s }) => !s.required).map(({ i }) => i);
  const required = middle.filter(({ s }) => s.required).map(({ i }) => i);

  const all: Option[] = [];
  let truncated = false;

  // One mask per way to keep (1) or skip (0) each optional stop, fewest kept first.
  const masks = Array.from({ length: 1 << optional.length }, (_, mask) => mask).sort(
    (a, b) => bitCount(a) - bitCount(b) || a - b,
  );
  for (const [n, mask] of masks.entries()) {
    const share = all.length + Math.ceil((cap - all.length) / (masks.length - n));
    const kept = optional.filter((_, b) => mask & (1 << b));
    const skipped = optional.filter((_, b) => !(mask & (1 << b)));
    // Plan order for the stops kept; orders() permutes them when the order is flexible.
    const included = [...required, ...kept].sort((a, b) => a - b);
    search: for (const order of orders(input, included)) {
      for (const visits of fillings(input, order)) {
        if (all.length >= share) {
          truncated = true;
          break search;
        }
        const legs = legsFor(input, visits);
        if (legs) all.push(evaluate(input, visits, legs, skipped));
      }
    }
  }

  if (input.objective === "balanced") balance(input, all);
  const byCost = (a: Option, b: Option) => a.cost - b.cost || a.arriveMs - b.arriveMs;
  const feasible = all.filter((o) => o.mustBroken.length === 0).sort(byCost);
  if (feasible.length > 0) {
    return {
      status: "solved",
      best: feasible[0]!,
      all,
      considered: all.length,
      truncated,
    };
  }
  const nearest =
    [...all].sort((a, b) => a.mustBroken.length - b.mustBroken.length || byCost(a, b))[0] ?? null;
  return { status: "infeasible", nearest, all, considered: all.length, truncated };
}
