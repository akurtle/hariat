import type { FuelType, PlaceHours, TripConstraints } from "@hariat/shared";
import { describe, expect, it } from "vitest";
import { checksFor, clock, infeasibleOf, nextClock, reasonsFor } from "../src/solver/explain";
import { requirementsOf } from "../src/solver/requirements";
import { solve, type SolveInput, type SolverStop } from "../src/solver/solve";

// SYNTHETIC: a made-up town with travel times in minutes.
const TZ = 0;
const NOON = Date.UTC(2026, 11, 22, 12, 0); // a Tuesday
const MIN = 60_000;

const TIMES: Record<string, number> = {
  "A>B": 20, // origin → destination, straight
  "A>c1": 5,
  "c1>B": 18, // coffee 1: on the way
  "A>c2": 12,
  "c2>B": 20, // coffee 2: out of the way
  "A>f": 8,
  "f>B": 15,
  "c1>f": 6,
  "f>c1": 6,
  "c2>f": 9,
  "f>c2": 9,
  "c2>c1": 7,
};
const travel = (a: string, b: string) => {
  const m = TIMES[`${a}>${b}`];
  return m === undefined ? null : { seconds: m * 60, meters: m * 800 };
};

const always: PlaceHours = {
  periods: [{ open: { day: 0, hour: 0, minute: 0 } }],
  utcOffsetMinutes: TZ,
};
const never: PlaceHours = { periods: [], utcOffsetMinutes: TZ };

const origin: SolverStop = {
  slot: "s1",
  role: "origin",
  label: "Home",
  required: true,
  dwellMinutes: 0,
  candidates: [{ ref: "A", name: "Home" }],
};
const destination: SolverStop = {
  slot: "s9",
  role: "destination",
  label: "Office",
  required: true,
  dwellMinutes: 0,
  candidates: [{ ref: "B", name: "Office" }],
};
const coffee = (over: Partial<SolverStop> = {}): SolverStop => ({
  slot: "s2",
  role: "stop",
  label: "the coffee stop",
  required: true,
  dwellMinutes: 15,
  candidates: [
    { ref: "c1", name: "Bean There", hours: always },
    { ref: "c2", name: "Grounds", hours: always },
  ],
  ...over,
});
const fuel = (over: Partial<SolverStop> = {}): SolverStop => ({
  slot: "s3",
  role: "stop",
  label: "the fuel stop",
  required: true,
  dwellMinutes: 10,
  candidates: [{ ref: "f", name: "Gas Bar", hours: always }],
  ...over,
});

const input = (over: Partial<SolveInput> = {}): SolveInput => ({
  stops: [origin, coffee(), destination],
  order: "fixed",
  rules: [],
  arriveBy: null,
  maxDetour: null,
  openOnArrival: "ignore",
  requirements: [],
  budget: null,
  objective: "fastest",
  departMs: NOON,
  maxWaitMinutes: 30,
  travel,
  ...over,
});

const refs = (r: ReturnType<typeof solve>) =>
  r.status === "solved" ? r.best.visits.map((v) => v.candidate.ref) : null;

describe("trip solver", () => {
  it("picks the candidate that gets there soonest, and says why", () => {
    const i = input();
    const r = solve(i);
    expect(refs(r)).toEqual(["A", "c1", "B"]);
    if (r.status !== "solved") throw new Error("unsolved");
    // 5 min + 15 min visit + 18 min = 38 min after noon.
    expect(r.best.arriveMs).toBe(NOON + 38 * MIN);
    expect(r.considered).toBe(2);
    const reasons = reasonsFor(i, r.best, r.all, r, TZ);
    expect(reasons[0]).toBe("Fastest of 2 options compared: arrives 12:38 pm.");
    expect(reasons).toContain("Picked Bean There for the coffee stop: 9 min sooner than Grounds.");
  });

  it("takes the slower place when the faster one would be closed and opening is a must", () => {
    const stops = [
      origin,
      coffee({
        candidates: [
          { ref: "c1", name: "Bean There", hours: never },
          { ref: "c2", name: "Grounds", hours: always },
        ],
      }),
      destination,
    ];
    const i = input({ stops, openOnArrival: "must" });
    const r = solve(i);
    expect(refs(r)).toEqual(["A", "c2", "B"]);
    if (r.status !== "solved") throw new Error("unsolved");
    expect(reasonsFor(i, r.best, r.all, r, TZ)).toContain(
      "Picked Grounds for the coffee stop: Bean There would be closed when you got there.",
    );
    expect(checksFor(i, r.best, TZ)).toEqual([
      {
        label: "Stops open when you arrive",
        strength: "must",
        status: "met",
        detail: "Open when you arrive",
      },
    ]);
  });

  it("never reports unknown hours as met", () => {
    const stops = [
      origin,
      coffee({ candidates: [{ ref: "c1", name: "Bean There" }] }),
      destination,
    ];
    const i = input({ stops, openOnArrival: "must" });
    const r = solve(i);
    if (r.status !== "solved") throw new Error("unsolved");
    expect(checksFor(i, r.best, TZ)[0]).toMatchObject({
      status: "unknown",
      detail: "No opening hours for Bean There",
    });
  });

  it("waits for a stop that opens soon and counts the wait", () => {
    const opensAt1220: PlaceHours = {
      periods: [{ open: { day: 2, hour: 12, minute: 20 }, close: { day: 2, hour: 18, minute: 0 } }],
      utcOffsetMinutes: TZ,
    };
    const stops = [
      origin,
      coffee({ candidates: [{ ref: "c1", name: "Bean There", hours: opensAt1220 }] }),
      destination,
    ];
    const r = solve(input({ stops, openOnArrival: "must" }));
    if (r.status !== "solved") throw new Error("unsolved");
    // Arrive 12:05, wait 15, visit 15, drive 18 → 12:53.
    expect(r.best.timeline[1]).toMatchObject({ waitMinutes: 15, opening: "opens_later" });
    expect(r.best.arriveMs).toBe(NOON + 53 * MIN);
  });

  it("meets a deadline or explains what to relax", () => {
    const i = input({ arriveBy: { atMs: NOON + 30 * MIN, strength: "must" } });
    const r = solve(i);
    expect(r.status).toBe("infeasible");
    if (r.status !== "infeasible") throw new Error("solved");
    const out = infeasibleOf(i, r.nearest, r.all, TZ);
    expect(out.reasons).toEqual(["The earliest you can arrive is 12:38 pm, after 12:30 pm."]);
    expect(out.options).toEqual([
      {
        label: "Arrive by 12:40 pm instead",
        message: "Change the deadline: arrive by 12:40 pm instead of 12:30 pm.",
      },
      { label: "Skip the coffee stop (arrive 12:20 pm)", message: "Skip the coffee stop." },
    ]);
  });

  it("treats a preferred deadline as a cost, not a wall", () => {
    const i = input({ arriveBy: { atMs: NOON + 30 * MIN, strength: "prefer" } });
    const r = solve(i);
    if (r.status !== "solved") throw new Error("unsolved");
    expect(checksFor(i, r.best, TZ)).toEqual([
      {
        label: "Arrive by 12:30 pm",
        strength: "prefer",
        status: "missed",
        detail: "Arrives 12:38 pm, 8 min late",
      },
    ]);
  });

  it("drops an optional stop that would break a must, and keeps one that fits", () => {
    const tight = input({
      stops: [origin, coffee({ required: false }), destination],
      arriveBy: { atMs: NOON + 30 * MIN, strength: "must" },
    });
    const r = solve(tight);
    expect(refs(r)).toEqual(["A", "B"]);
    if (r.status !== "solved") throw new Error("unsolved");
    expect(reasonsFor(tight, r.best, r.all, r, TZ)).toContain(
      "Left out the coffee stop: with it you'd arrive late.",
    );

    const roomy = input({ stops: [origin, coffee({ required: false }), destination] });
    const kept = solve(roomy);
    expect(refs(kept)).toEqual(["A", "c1", "B"]);
    if (kept.status !== "solved") throw new Error("unsolved");
    expect(reasonsFor(roomy, kept.best, kept.all, kept, TZ)).toContain(
      "Kept the coffee stop: it only adds 18 min.",
    );
  });

  it("leaves optional stops out when asked for the fewest stops", () => {
    const i = input({
      stops: [origin, coffee({ required: false }), destination],
      objective: "fewest_stops",
    });
    const r = solve(i);
    expect(refs(r)).toEqual(["A", "B"]);
    if (r.status !== "solved") throw new Error("unsolved");
    expect(reasonsFor(i, r.best, r.all, r, TZ)).toContain(
      "Left out the coffee stop: you asked for the fewest stops.",
    );
  });

  it("reorders a flexible trip, but keeps the traveller's order rules", () => {
    // Plan order coffee → fuel; fuel first is quicker (8 + 10 + 6 + 15 + 18 vs 5 + 15 + 6 + 10 + 15).
    const stops = [
      origin,
      coffee({ candidates: [{ ref: "c1", name: "Bean There" }] }),
      fuel(),
      destination,
    ];
    const free = solve(input({ stops, order: "flexible" }));
    const fixed = solve(input({ stops, order: "fixed" }));
    if (free.status !== "solved" || fixed.status !== "solved") throw new Error("unsolved");
    expect(free.best.arriveMs).toBeLessThanOrEqual(fixed.best.arriveMs);

    const ruled = solve(
      input({ stops, order: "flexible", rules: [{ before: "s3", after: "s2" }] }),
    );
    expect(refs(ruled)).toEqual(["A", "f", "c1", "B"]);
  });

  it("holds a detour limit on extra travel (not time at the stop)", () => {
    // The best coffee adds 3 min of driving: 5 + 18 vs 20 straight.
    const r = solve(input({ maxDetour: { minutes: 2, strength: "must" } }));
    expect(r.status).toBe("infeasible");
    const ok = input({ maxDetour: { minutes: 10, strength: "must" } });
    const solved = solve(ok);
    if (solved.status !== "solved") throw new Error("unsolved");
    expect(checksFor(ok, solved.best, TZ)).toEqual([
      {
        label: "At most 10 min extra",
        strength: "must",
        status: "met",
        detail: "Adds 3 min of travel over going straight there",
      },
    ]);
  });

  it("reports no route when places don't connect", () => {
    const i = input({ travel: () => null });
    const r = solve(i);
    if (r.status !== "infeasible") throw new Error("solved");
    expect(infeasibleOf(i, r.nearest, r.all, TZ).reasons).toEqual([
      "There's no route that connects all of these places.",
    ]);
  });

  it("stops at the option cap instead of running away", () => {
    const many = Array.from({ length: 5 }, (_, k) =>
      coffee({
        slot: `s${k + 2}`,
        candidates: [
          { ref: "c1", name: "a" },
          { ref: "c2", name: "b" },
        ],
      }),
    );
    const r = solve(
      input({
        stops: [origin, ...many, destination],
        order: "flexible",
        travel: () => ({ seconds: 60, meters: 1 }),
        maxOptions: 100,
      }),
    );
    expect(r.considered).toBe(100);
    expect(r.truncated).toBe(true);
    if (r.status !== "solved") throw new Error("unsolved");
    // It can't call this the best of everything when it didn't look at everything.
    expect(reasonsFor(input(), r.best, r.all, r, TZ)[0]).toMatch(/more than I could check/);
  });

  it("shares the cap between keeping and skipping optional stops", () => {
    const optional = Array.from({ length: 3 }, (_, k) =>
      coffee({
        slot: `s${k + 2}`,
        required: false,
        candidates: Array.from({ length: 5 }, (_, c) => ({ ref: `c${k}${c}`, name: `${k}${c}` })),
      }),
    );
    const r = solve(
      input({
        stops: [origin, ...optional, destination],
        order: "flexible",
        travel: () => ({ seconds: 60, meters: 1 }),
        maxOptions: 100,
      }),
    );
    expect(r.truncated).toBe(true);
    if (r.status !== "solved") throw new Error("unsolved");
    // Every choice of stops was looked at: none, some and all three kept.
    expect(new Set(r.all.map((o) => o.visits.length))).toEqual(new Set([2, 3, 4, 5]));
  });
});

/** The plan's constraints with only these set, as the solver's requirements. */
const NONE: TripConstraints = {
  arrive_by: null,
  max_detour_minutes: null,
  open_on_arrival: "ignore",
  avoid: [],
  wheelchair_parking: "ignore",
  fuel_type: null,
  ev_connector: null,
  budget: null,
};
const needs = (c: Partial<TripConstraints>) => ({
  requirements: requirementsOf({ ...NONE, ...c }),
});

describe("trip solver: wheelchair parking", () => {
  const stopsWith = (c1?: boolean, c2?: boolean, office?: boolean): SolverStop[] => [
    origin,
    coffee({
      candidates: [
        { ref: "c1", name: "Bean There", hours: always, wheelchairParking: c1 },
        { ref: "c2", name: "Grounds", hours: always, wheelchairParking: c2 },
      ],
    }),
    { ...destination, candidates: [{ ref: "B", name: "Office", wheelchairParking: office }] },
  ];

  it("a must skips the faster place that has none, says why, and checks every place", () => {
    const i = input({
      stops: stopsWith(false, true, true),
      ...needs({ wheelchair_parking: "must" }),
    });
    const r = solve(i);
    expect(refs(r)).toEqual(["A", "c2", "B"]);
    if (r.status !== "solved") throw new Error("unsolved");
    expect(reasonsFor(i, r.best, r.all, r, TZ)).toContain(
      "Passed over Bean There: no wheelchair-accessible parking.",
    );
    expect(checksFor(i, r.best, TZ)).toEqual([
      {
        label: "Wheelchair-accessible parking",
        strength: "must",
        status: "met",
        detail: "At Grounds and Office",
      },
    ]);
  });

  it("unknown parking isn't a broken must, but the check says it couldn't tell", () => {
    const i = input({
      stops: stopsWith(undefined, undefined, true),
      ...needs({ wheelchair_parking: "must" }),
    });
    const r = solve(i);
    expect(refs(r)).toEqual(["A", "c1", "B"]);
    if (r.status !== "solved") throw new Error("unsolved");
    expect(checksFor(i, r.best, TZ)[0]).toMatchObject({
      status: "unknown",
      detail: "No information for Bean There",
    });
  });

  it("prefer weighs it against time; ignore doesn't look", () => {
    const prefer = solve(
      input({ stops: stopsWith(false, true), ...needs({ wheelchair_parking: "prefer" }) }),
    );
    expect(refs(prefer)).toEqual(["A", "c2", "B"]);
    const ignore = solve(
      input({ stops: stopsWith(false, true), ...needs({ wheelchair_parking: "ignore" }) }),
    );
    expect(refs(ignore)).toEqual(["A", "c1", "B"]);
  });

  it("when no place has it, explains and offers to go anyway", () => {
    const i = input({
      stops: stopsWith(false, false, true),
      ...needs({ wheelchair_parking: "must" }),
    });
    const r = solve(i);
    expect(r.status).toBe("infeasible");
    if (r.status !== "infeasible") throw new Error("solved");
    const out = infeasibleOf(i, r.nearest, r.all, TZ);
    expect(out.reasons).toEqual(["No wheelchair-accessible parking at Bean There."]);
    expect(out.options.map((o) => o.label)).toContain("Go even without accessible parking");
  });

  it("a destination without it breaks the must too", () => {
    const r = solve(
      input({ stops: stopsWith(true, true, false), ...needs({ wheelchair_parking: "must" }) }),
    );
    expect(r.status).toBe("infeasible");
  });
});

describe("trip solver: fuel and EV plugs", () => {
  const fuelStop = (a?: FuelType[], b?: FuelType[]): SolverStop =>
    fuel({
      kind: "fuel",
      candidates: [
        { ref: "c1", name: "Harbour Fuel", hours: always, ...(a && { fuelTypes: a }) },
        { ref: "f", name: "Gas Bar", hours: always, ...(b && { fuelTypes: b }) },
      ],
    });
  const coffeeToo = coffee({ candidates: [{ ref: "c2", name: "Grounds", hours: always }] });

  it("a fuel must applies to the fuel stop only, and skips a station without it", () => {
    const stops = [origin, coffeeToo, fuelStop(["regular"], ["diesel", "regular"]), destination];
    const i = input({ stops, ...needs({ fuel_type: { type: "diesel", strength: "must" } }) });
    const r = solve(i);
    if (r.status !== "solved") throw new Error("unsolved");
    // Both stations are routable; Harbour Fuel is sooner, but it has no diesel.
    expect(r.considered).toBe(2);
    expect(r.best.visits.map((v) => v.candidate.name)).toEqual([
      "Home",
      "Grounds",
      "Gas Bar",
      "Office",
    ]);
    // The café isn't asked whether it sells diesel.
    expect(checksFor(i, r.best, TZ)).toEqual([
      { label: "Sells diesel", strength: "must", status: "met", detail: "At Gas Bar" },
    ]);
    expect(reasonsFor(i, r.best, r.all, r, TZ)).toContain("Passed over Harbour Fuel: no diesel.");
  });

  it("no fuel data is unknown, not missing", () => {
    const i = input({
      stops: [origin, fuelStop(), destination],
      ...needs({ fuel_type: { type: "diesel", strength: "must" } }),
    });
    const r = solve(i);
    if (r.status !== "solved") throw new Error("unsolved");
    expect(checksFor(i, r.best, TZ)[0]).toMatchObject({ status: "unknown" });
  });

  it("an EV plug must with no matching charger is infeasible, with 'Any charger' offered", () => {
    const charger: SolverStop = {
      ...fuel(),
      label: "the charging stop",
      kind: "ev_charging",
      candidates: [{ ref: "f", name: "Hub", hours: always, evConnectors: ["j1772", "nacs"] }],
    };
    const i = input({
      stops: [origin, charger, destination],
      ...needs({ ev_connector: { type: "ccs1", strength: "must" } }),
    });
    const r = solve(i);
    if (r.status !== "infeasible") throw new Error("solved");
    const out = infeasibleOf(i, r.nearest, r.all, TZ);
    expect(out.reasons).toEqual(["No CCS1 charging at Hub."]);
    expect(out.options.map((o) => o.label)).toContain("Any charger");
  });
});

describe("times", () => {
  it("formats the trip's local clock", () => {
    expect(clock(Date.UTC(2026, 11, 22, 20, 5), -210)).toBe("4:35 pm");
    expect(clock(Date.UTC(2026, 11, 22, 3, 30), -210)).toBe("12:00 am");
  });

  it("reads a deadline as the next time the clock shows it", () => {
    const now = Date.UTC(2026, 11, 22, 18, 0); // 2:30 pm in St. John's
    expect(nextClock("17:00", now, -210)).toBe(Date.UTC(2026, 11, 22, 20, 30));
    expect(nextClock("09:00", now, -210)).toBe(Date.UTC(2026, 11, 23, 12, 30)); // tomorrow
  });
});

describe("trip solver: budget", () => {
  const CAD = (low: number, high: number | null) => ({ low, high, currency: "CAD" });
  /** Bean There is on the way but dear; Grounds is out of the way and cheap. */
  const priced = (a?: ReturnType<typeof CAD>, b?: ReturnType<typeof CAD>) =>
    coffee({
      kind: "coffee",
      candidates: [
        { ref: "c1", name: "Bean There", hours: always, ...(a && { price: a }) },
        { ref: "c2", name: "Grounds", hours: always, ...(b && { price: b }) },
      ],
    });
  const budget = (amount: number, strength: "must" | "prefer" = "must", people = 1) => ({
    budget: { amount, currency: "CAD", people, strength },
  });

  it("skips a place over budget by itself and says why", () => {
    const i = input({
      stops: [origin, priced(CAD(20, 30), CAD(5, 10)), destination],
      ...budget(15),
    });
    const r = solve(i);
    if (r.status !== "solved") throw new Error("unsolved");
    expect(r.best.visits[1]!.candidate.name).toBe("Grounds");
    expect(checksFor(i, r.best, TZ)).toEqual([
      { label: "Spend at most $15", strength: "must", status: "met", detail: "$5–$10 at Grounds" },
    ]);
    expect(reasonsFor(i, r.best, r.all, r, TZ)).toContain(
      "Passed over Bean There: more than your $15 budget by itself.",
    );
  });

  it("multiplies by the party, and a total that could go over is unknown, not met", () => {
    const i = input({
      stops: [origin, priced(CAD(20, 30), CAD(5, 10)), destination],
      ...budget(15, "must", 2),
    });
    const r = solve(i);
    if (r.status !== "solved") throw new Error("unsolved");
    expect(checksFor(i, r.best, TZ)[0]).toEqual({
      label: "Spend at most $15 for 2",
      strength: "must",
      status: "unknown",
      detail: "$10–$20 for 2 at Grounds: could go over $15",
    });
  });

  it("nothing in budget: infeasible, with a raise that was solved again", () => {
    const i = input({
      stops: [origin, priced(CAD(20, 30), CAD(5, 10)), destination],
      ...budget(4),
    });
    const r = solve(i);
    if (r.status !== "infeasible") throw new Error("solved");
    const out = infeasibleOf(i, r.nearest, r.all, TZ);
    expect(out.reasons).toEqual(["Even the cheapest choice of places comes to $5, over your $4."]);
    expect(out.options).toContainEqual({
      label: "Raise the budget to $10",
      message: "My budget can go up to $10.",
    });
  });

  it("a prefer budget is a cost, not a wall", () => {
    const i = input({
      stops: [origin, priced(CAD(20, 30), CAD(18, 25)), destination],
      ...budget(15, "prefer"),
    });
    const r = solve(i);
    if (r.status !== "solved") throw new Error("unsolved");
    // Both are over, so the sooner one wins; the check says it's missed.
    expect(r.best.visits[1]!.candidate.name).toBe("Bean There");
    expect(checksFor(i, r.best, TZ)[0]).toMatchObject({
      status: "missed",
      detail: "$20–$30 at Bean There, over $15",
    });
  });

  it("a café with no price, or a price in another currency, can't be checked", () => {
    const usd = { low: 3, high: 6, currency: "USD" };
    const stops = [
      origin,
      coffee({
        kind: "coffee",
        candidates: [{ ref: "c1", name: "Bean There", hours: always, price: usd }],
      }),
      destination,
    ];
    const i = input({ stops, ...budget(15) });
    const r = solve(i);
    if (r.status !== "solved") throw new Error("unsolved");
    expect(checksFor(i, r.best, TZ)[0]).toMatchObject({
      status: "unknown",
      detail: "No prices for Bean There",
    });
    const j = input({ stops: [origin, priced(), destination], ...budget(15) });
    const s = solve(j);
    if (s.status !== "solved") throw new Error("unsolved");
    expect(checksFor(j, s.best, TZ)[0]).toMatchObject({ status: "unknown" });
  });

  it("doesn't count fuel bought, and adds the route's tolls once the route is known", () => {
    const stops = [
      origin,
      priced(CAD(5, 10)),
      fuel({ kind: "fuel" }),
      { ...destination, candidates: [{ ref: "B", name: "Office" }] },
    ];
    const i = input({ stops, ...budget(30) });
    const r = solve(i);
    if (r.status !== "solved") throw new Error("unsolved");
    const priceRoute = { tolls: true, tollPrice: [{ currency: "CAD", amount: 4.5 }] };
    expect(checksFor(i, r.best, TZ, priceRoute)[0]).toMatchObject({
      status: "met",
      detail:
        "$10–$15 at Bean There; includes $4.50 in tolls; not counting what you buy at Gas Bar",
    });
    expect(checksFor(i, r.best, TZ, { tolls: false })[0]!.detail).toBe(
      "$5–$10 at Bean There; no tolls; not counting what you buy at Gas Bar",
    );
    expect(checksFor(i, r.best, TZ, { tolls: true })[0]).toMatchObject({ status: "unknown" });
  });
});

describe("trip solver: objectives", () => {
  // SYNTHETIC: Bean There is fast but far (a highway loop); Grounds is the shortest but
  // slow; Corner Cafe is in between. [minutes, km] per leg.
  const ROADS: Record<string, [number, number]> = {
    "A>B": [20, 6],
    "A>c1": [5, 6],
    "c1>B": [18, 10],
    "A>c2": [12, 3],
    "c2>B": [20, 4],
    "A>c3": [6, 4],
    "c3>B": [18, 4],
  };
  const roads = (a: string, b: string) => {
    const r = ROADS[`${a}>${b}`];
    return r ? { seconds: r[0] * 60, meters: r[1] * 1000 } : null;
  };
  const cafes = (over: Partial<SolverStop> = {}) =>
    coffee({
      kind: "coffee",
      candidates: [
        {
          ref: "c1",
          name: "Bean There",
          hours: always,
          wheelchairEntrance: true,
          wheelchairParking: false,
        },
        {
          ref: "c2",
          name: "Grounds",
          hours: always,
          wheelchairEntrance: true,
          wheelchairParking: true,
        },
        { ref: "c3", name: "Corner Cafe", hours: always },
      ],
      ...over,
    });
  const run = (objective: SolveInput["objective"], over: Partial<SolveInput> = {}) => {
    const i = input({ stops: [origin, cafes(), destination], travel: roads, objective, ...over });
    const r = solve(i);
    if (r.status !== "solved") throw new Error("unsolved");
    return {
      i,
      r,
      name: r.best.visits[1]?.candidate.name,
      why: reasonsFor(i, r.best, r.all, r, TZ),
    };
  };

  it("fastest takes the highway loop", () => {
    expect(run("fastest").name).toBe("Bean There");
  });

  it("lowest fuel takes the least driving, and says what it costs in time", () => {
    const { name, why } = run("lowest_fuel");
    expect(name).toBe("Grounds");
    expect(why).toEqual([
      "Least driving of 3 options compared: 7.0 km, arrives 12:47 pm.",
      "The fastest option arrives 9 min sooner but drives 9.0 km more.",
      "Picked Grounds for the coffee stop: 1.0 km less driving than Corner Cafe.",
    ]);
  });

  it("lowest fuel leaves out an optional stop that adds driving", () => {
    const { r, why } = run("lowest_fuel", {
      stops: [origin, cafes({ required: false }), destination],
    });
    expect(r.best.visits.map((v) => v.candidate.name)).toEqual(["Home", "Office"]);
    expect(why).toContain("Left out the coffee stop: it adds 1.0 km of driving.");
    // Fastest keeps it: it only adds a few minutes.
    const fast = run("fastest", { stops: [origin, cafes({ required: false }), destination] });
    expect(fast.r.best.visits).toHaveLength(3);
  });

  it("balanced weighs time and distance against the best of each", () => {
    const { name, why } = run("balanced");
    expect(name).toBe("Corner Cafe");
    expect(why.slice(0, 3)).toEqual([
      "Balances time and distance of 3 options compared: 8.0 km, arrives 12:39 pm.",
      "1 min slower than the fastest option, with 8.0 km less driving.",
      "8 min sooner than the shortest option, for 1.0 km more driving.",
    ]);
  });

  it("accessible puts Google's accessibility data first, with a check for each feature", () => {
    const plan = { objective: "accessible" as const, mode: "drive" as const };
    const { i, r, name, why } = run("accessible", {
      requirements: requirementsOf(NONE, plan),
    });
    expect(name).toBe("Grounds");
    expect(why).toContain(
      "The fastest option arrives 9 min sooner, at places Google lists as less accessible.",
    );
    expect(why).toContain("Passed over Bean There: no wheelchair-accessible parking.");
    expect(why).toContain(
      "Picked Grounds for the coffee stop: Google lists more wheelchair access there than at Corner Cafe.",
    );
    expect(checksFor(i, r.best, TZ).map((c) => [c.label, c.strength, c.status])).toEqual([
      // The Office has no data, so neither check can be met.
      ["Wheelchair-accessible entrance", "prefer", "unknown"],
      ["Wheelchair-accessible parking", "prefer", "unknown"],
    ]);
    // Walking: only the entrance counts.
    expect(
      requirementsOf(NONE, { objective: "accessible", mode: "walk" }).map((q) => q.id),
    ).toEqual(["wheelchair_entrance"]);
  });
});
