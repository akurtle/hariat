import Anthropic from "@anthropic-ai/sdk";
import type { LatLng, Place, PlaceHours, Route, RouteRequest } from "@hariat/shared";
import { describe, expect, it, vi } from "vitest";
import type { Matrix } from "../src/routing/matrix";
import type { PlannerModel } from "../src/planner/model";
import { createPlanner, type PlannerOptions } from "../src/planner/service";
import { SessionStore } from "../src/planner/session";

type Msg = Anthropic.Beta.BetaMessageParam;
type Block = Anthropic.Beta.BetaContentBlock;

// SYNTHETIC places, hours and travel times, for tests only.
const NOON = new Date(Date.UTC(2026, 11, 22, 12, 0)); // Tuesday, UTC
const always: PlaceHours = {
  periods: [{ open: { day: 0, hour: 0, minute: 0 } }],
  utcOffsetMinutes: 0,
};
const never: PlaceHours = { periods: [], utcOffsetMinutes: 0 };

const PLACES: Record<string, Place[]> = {
  coffee: [
    {
      id: "G1",
      name: "Closed Cafe",
      address: "1 Water St",
      lat: 47.562,
      lng: -52.71,
      provider: "google",
      hours: never,
      wheelchairParking: true,
      price: { low: 3, high: 6, currency: "CAD" },
    },
    {
      id: "G2",
      name: "Open Cafe",
      address: "9 Water St",
      lat: 47.565,
      lng: -52.7,
      provider: "google",
      hours: always,
      wheelchairParking: false,
      price: { low: 20, high: 30, currency: "CAD" },
    },
  ],
  "signal hill": [
    {
      id: "G3",
      name: "Signal Hill",
      address: "St. John's",
      lat: 47.5701,
      lng: -52.6819,
      provider: "google",
      wheelchairParking: true,
    },
  ],
};
const geocode = vi.fn(async (q: string) => PLACES[q.toLowerCase()] ?? []);

/** About a minute per 0.005° of travel, both ways the same. */
const seconds = (a: LatLng, b: LatLng) =>
  Math.round(((Math.abs(a.lat - b.lat) + Math.abs(a.lng - b.lng)) / 0.005) * 60);
const matrix = vi.fn<Matrix>(async (points) =>
  points.map((a) => points.map((b) => ({ seconds: seconds(a, b), meters: seconds(a, b) * 10 }))),
);
function route(req: RouteRequest): Route {
  const legs = req.stops.slice(1).map((b, i) => {
    const s = seconds(req.stops[i]!, b);
    return { distanceMeters: s * 10, durationSeconds: s };
  });
  const total = legs.reduce((n, l) => n + l.durationSeconds, 0);
  return {
    provider: "google",
    mode: req.mode,
    trafficAware: true,
    distanceMeters: total * 10,
    durationSeconds: total,
    legs,
    path: req.stops,
    warnings: [],
  };
}

const HERE = { lat: 47.5615, lng: -52.7126 };
const OPTIONS: PlannerOptions = {
  maxSteps: 8,
  modelTimeoutMs: 10_000,
  turnDeadlineMs: 30_000,
  toolAttempts: 1,
  toolRetryDelayMs: 0,
  proposalTtlMs: 15 * 60_000,
  faults: {},
  maxSearches: 3,
  maxWaitMinutes: 30,
  maxCandidates: 4,
  minModelCallMs: 1_000,
  routeMaxAgeMs: 5 * 60_000,
  minMoveM: 50,
};

let ids = 0;
const toolUse = (name: string, input: unknown): Block =>
  ({ type: "tool_use", id: `tu_${++ids}`, name, input }) as Block;
const message = (content: Block[]) =>
  ({
    id: `msg_${++ids}`,
    type: "message",
    role: "assistant",
    model: "scripted",
    content,
    stop_reason: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  }) as unknown as Anthropic.Beta.BetaMessage;

type Step = (messages: Msg[]) => Block[];
function scripted(...steps: Step[]): PlannerModel {
  let n = 0;
  return async ({ messages }) => {
    const step = steps[n++];
    if (!step) throw new Error("script ran out of steps");
    return message(step(messages));
  };
}

function lastResult(messages: Msg[]) {
  const m = messages.at(-1)!;
  const blocks = Array.isArray(m.content) ? m.content : [];
  const r = blocks.find((b) => b.type === "tool_result") as Anthropic.Beta.BetaToolResultBlockParam;
  return { isError: !!r.is_error, body: JSON.parse(String(r.content)) };
}

const coffeeTrip = (constraints: object, required = true) =>
  toolUse("draft_plan", {
    summary: "Coffee on the way to Signal Hill",
    mode: "drive",
    slots: [
      {
        slot: "s1",
        role: "origin",
        source: "here",
        query: null,
        kind: null,
        required: true,
        visit_minutes: null,
      },
      {
        slot: "s2",
        role: "stop",
        source: "category",
        query: "coffee",
        kind: "coffee",
        required,
        visit_minutes: 10,
      },
      {
        slot: "s3",
        role: "destination",
        source: "named",
        query: "Signal Hill",
        kind: null,
        required: true,
        visit_minutes: null,
      },
    ],
    order: "fixed",
    order_rules: [],
    constraints: {
      arrive_by: null,
      max_detour_minutes: null,
      open_on_arrival: "ignore",
      ...constraints,
    },
    objective: "fastest",
  });

const SEARCH: Step = () => [
  toolUse("search_nearby_places", { slot: "s2", query: "coffee" }),
  toolUse("geocode_place", { slot: "s3", query: "Signal Hill" }),
];

function setup(...steps: Step[]) {
  return createPlanner({
    model: scripted(...steps),
    sessions: new SessionStore({ ttlMs: 60_000, maxSessions: 10 }),
    geocode,
    route: vi.fn(async (req: RouteRequest) => route(req)),
    matrix,
    options: OPTIONS,
    now: () => NOON,
  });
}

describe("planner: optimize_trip", () => {
  it("passes the budget to the solver and prices the final route's tolls", async () => {
    const routes: RouteRequest[] = [];
    const planner = createPlanner({
      model: scripted(
        (m) => [
          coffeeTrip({ budget: { amount: 10, currency: "CAD", people: 1, strength: "must" } }),
          ...SEARCH(m),
        ],
        () => [toolUse("optimize_trip", { choices: [] })],
        (m) => [
          toolUse("save_trip", {
            title: "Coffee, then the hill",
            stop_refs: lastResult(m).body.stop_refs,
            mode: "drive",
          }),
        ],
      ),
      sessions: new SessionStore({ ttlMs: 60_000, maxSessions: 10 }),
      geocode,
      route: vi.fn(async (req: RouteRequest) => {
        routes.push(req);
        return { ...route(req), tolls: true, tollPrice: [{ currency: "CAD", amount: 2 }] };
      }),
      matrix,
      options: OPTIONS,
      now: () => NOON,
    });
    const res = await planner.turn({
      message: "Coffee on the way to Signal Hill, under $10",
      here: HERE,
      utcOffsetMinutes: 0,
    });
    const p = res.proposal!;
    // Open Cafe is sooner, but $20 at the least.
    expect(p.stops.map((s) => s.name)).toEqual(["Your location", "Closed Cafe", "Signal Hill"]);
    expect(routes.map((r) => r.tollPrices)).toEqual([true]);
    expect(p.solution!.checks).toContainEqual({
      label: "Spend at most $10",
      strength: "must",
      status: "met",
      detail: "$5–$8 at Closed Cafe; includes $2 in tolls",
    });
    expect(p.solution!.reasons).toContain(
      "Passed over Open Cafe: more than your $10 budget by itself.",
    );
  });

  it("passes wheelchair parking to the solver: a must skips the café without it", async () => {
    const planner = setup(
      (m) => [coffeeTrip({ wheelchair_parking: "must" }), ...SEARCH(m)],
      () => [toolUse("optimize_trip", { choices: [] })],
      (m) => [
        toolUse("save_trip", {
          title: "Coffee, then the hill",
          stop_refs: lastResult(m).body.stop_refs,
          mode: "drive",
        }),
      ],
    );
    const res = await planner.turn({
      message: "Coffee on the way to Signal Hill; I need accessible parking",
      here: HERE,
      utcOffsetMinutes: 0,
    });
    const p = res.proposal!;
    expect(p.stops.map((s) => s.name)).toEqual(["Your location", "Closed Cafe", "Signal Hill"]);
    expect(p.solution!.checks).toContainEqual(
      expect.objectContaining({ label: "Wheelchair-accessible parking", status: "met" }),
    );
    expect(p.solution!.reasons).toContain(
      "Passed over Open Cafe: no wheelchair-accessible parking.",
    );
    expect(res.plan!.constraints.wheelchair_parking).toBe("must");
  });

  it("lets the solver choose the stop, then proposes its answer with checks and reasons", async () => {
    const planner = setup(
      (m) => [
        coffeeTrip({ arrive_by: { time: "13:00", strength: "must" }, open_on_arrival: "must" }),
        ...SEARCH(m),
      ],
      () => [toolUse("optimize_trip", { choices: [] })],
      (m) => [
        toolUse("save_trip", {
          title: "Coffee, then the hill",
          stop_refs: lastResult(m).body.stop_refs,
          mode: "drive",
        }),
      ],
    );
    const res = await planner.turn({
      message: "Coffee on the way to Signal Hill, there by 1, somewhere open",
      here: HERE,
      utcOffsetMinutes: 0,
    });

    const p = res.proposal!;
    expect(p.stops.map((s) => s.name)).toEqual(["Your location", "Open Cafe", "Signal Hill"]);
    expect(p.stops[1]!.dwellMinutes).toBe(10); // the traveller's visit_minutes
    const sol = p.solution!;
    expect(sol.checks.map((c) => [c.label, c.strength, c.status])).toEqual([
      ["Arrive by 1:00 pm", "must", "met"],
      ["Stops open when you arrive", "must", "met"],
    ]);
    expect(sol.reasons).toContain(
      "Picked Open Cafe for the coffee stop: Closed Cafe would be closed when you got there.",
    );
    expect(sol.timeline.map((t) => t.name)).toEqual(["Your location", "Open Cafe", "Signal Hill"]);
    expect(sol.considered).toBe(2);
    expect(res.plan!.slots.map((s) => [s.slot, s.status, s.place])).toEqual([
      ["s1", "chosen", "Your location"],
      ["s2", "chosen", "Open Cafe"],
      ["s3", "chosen", "Signal Hill"],
    ]);
    expect(res.steps.filter((s) => s.kind === "tool").map((s) => s.name)).toEqual([
      "draft_plan",
      "search_nearby_places",
      "geocode_place",
      "optimize_trip",
      "save_trip",
    ]);
  });

  it("won't propose a constrained plan the solver hasn't checked", async () => {
    let refs: string[] = [];
    const planner = setup(
      (m) => [coffeeTrip({ arrive_by: { time: "13:00", strength: "must" } }), ...SEARCH(m)],
      (m) => {
        const found = JSON.stringify(m);
        refs = [
          "here",
          /"ref":"(p\d+)","name":"Closed Cafe"/.exec(found)![1]!,
          /"ref":"(p\d+)","name":"Signal Hill"/.exec(found)![1]!,
        ];
        return [toolUse("save_trip", { title: "t", stop_refs: refs, mode: "drive" })];
      },
      (m) => {
        const r = lastResult(m);
        expect(r).toMatchObject({ isError: true, body: { error: "plan_mismatch" } });
        expect(r.body.message).toContain("optimize_trip");
        return [{ type: "text", text: "ok", citations: null } as Block];
      },
    );
    const res = await planner.turn({ message: "x", here: HERE });
    expect(res.proposal).toBeUndefined();
  });

  it("shows what to relax when the musts can't all be met", async () => {
    const planner = setup(
      (m) => [coffeeTrip({ arrive_by: { time: "12:10", strength: "must" } }), ...SEARCH(m)],
      () => [toolUse("optimize_trip", { choices: [] })],
    );
    const res = await planner.turn({ message: "x", here: HERE, utcOffsetMinutes: 0 });
    expect(res.reply).toBe("I can't fit everything you asked for. Pick what to change:");
    expect(res.infeasible!.reasons[0]).toMatch(
      /^The earliest you can arrive is 12:\d\d pm, after 12:10 pm\.$/,
    );
    expect(res.infeasible!.options.map((o) => o.message)).toEqual([
      expect.stringMatching(/^Change the deadline: arrive by 12:\d[05] pm instead of 12:10 pm\.$/),
      "Skip the coffee stop.",
    ]);
    expect(res.proposal).toBeUndefined();
  });

  it("leaves out an optional stop that doesn't fit, and the plan shows it skipped", async () => {
    const planner = setup(
      (m) => [coffeeTrip({ arrive_by: { time: "12:15", strength: "must" } }, false), ...SEARCH(m)],
      () => [toolUse("optimize_trip", { choices: [] })],
      (m) => [
        toolUse("save_trip", {
          title: "Straight there",
          stop_refs: lastResult(m).body.stop_refs,
          mode: "drive",
        }),
      ],
    );
    const res = await planner.turn({ message: "x", here: HERE, utcOffsetMinutes: 0 });
    expect(res.proposal!.stops.map((s) => s.name)).toEqual(["Your location", "Signal Hill"]);
    expect(res.proposal!.solution!.skipped).toEqual(["the coffee stop"]);
    expect(res.plan!.slots.map((s) => s.status)).toEqual(["chosen", "skipped", "chosen"]);
  });

  it("says so when travel times aren't available", async () => {
    const planner = createPlanner({
      model: scripted(
        (m) => [coffeeTrip({ open_on_arrival: "must" }), ...SEARCH(m)],
        () => [toolUse("optimize_trip", { choices: [] })],
        (m) => {
          expect(lastResult(m)).toMatchObject({ isError: true, body: { error: "unavailable" } });
          return [{ type: "text", text: "Can't optimise here.", citations: null } as Block];
        },
      ),
      sessions: new SessionStore({ ttlMs: 60_000, maxSessions: 10 }),
      geocode,
      options: OPTIONS,
      now: () => NOON,
    });
    expect((await planner.turn({ message: "x", here: HERE })).reply).toBe("Can't optimise here.");
  });
});
