import Anthropic from "@anthropic-ai/sdk";
import type { Place, PlanStreamEvent, Route, RouteRequest, TripProposal } from "@hariat/shared";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import type { PlannerModel } from "../src/planner/model";
import {
  createPlanner,
  IdempotencyReplay,
  type PlannerDeps,
  type PlannerOptions,
  type PlannerTrace,
  TripMovedOn,
  type TripSaver,
} from "../src/planner/service";
import type { RunningTrip } from "../src/planner/change";
import { PlaceRegistry, SessionStore } from "../src/planner/session";
import { RoutingError } from "../src/routing/types";
import { DWELL_MINUTES, TOOL_DEFINITIONS } from "../src/planner/tools";

type Msg = Anthropic.Beta.BetaMessageParam;
type Block = Anthropic.Beta.BetaContentBlock;

// ---------------------------------------------------------------------------
// SYNTHETIC fixtures: hand-written places and routes for tests only.
// ---------------------------------------------------------------------------

const PLACES: Record<string, Place[]> = {
  "avalon mall": [
    { id: "W1", name: "Avalon Mall", address: "Thorburn Road", lat: 47.5613, lng: -52.7539 },
    {
      id: "N2",
      name: "Avalon Mall - Upper Stop",
      address: "O'Leary Avenue",
      lat: 47.56,
      lng: -52.7575,
    },
  ],
  coffee: [
    { id: "N3", name: "Jumping Bean", address: "Water Street", lat: 47.5658, lng: -52.7076 },
  ],
  "signal hill": [
    { id: "R4", name: "Signal Hill", address: "St. John's", lat: 47.5701, lng: -52.6819 },
  ],
};

const fakeGeocode = vi.fn(async (q: string) => PLACES[q.toLowerCase()] ?? []);

function fakeRoute(req: RouteRequest): Route {
  const legs = req.stops.slice(1).map(() => ({ distanceMeters: 2000, durationSeconds: 300 }));
  return {
    provider: "google",
    mode: req.mode,
    trafficAware: req.mode === "drive",
    distanceMeters: legs.length * 2000,
    durationSeconds: legs.length * 300,
    legs,
    path: req.stops,
    warnings: [],
  };
}

const USER = "user-1";
const demoUser = async () => ({ id: USER, email: "demo@hariat.local", demo: true });
const HERE = { lat: 47.5615, lng: -52.7126 };

const OPTIONS: PlannerOptions = {
  maxSteps: 8,
  modelTimeoutMs: 10_000,
  turnDeadlineMs: 30_000,
  toolAttempts: 2,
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

// ---------------------------------------------------------------------------
// Scripted model: each step looks at the conversation so far and answers.
// ---------------------------------------------------------------------------

let ids = 0;
const toolUse = (name: string, input: unknown): Block =>
  ({ type: "tool_use", id: `tu_${++ids}`, name, input }) as Block;
const text = (t: string): Block => ({ type: "text", text: t, citations: null }) as Block;

function message(content: Block[], stop?: Anthropic.Beta.BetaMessage["stop_reason"]) {
  return {
    id: `msg_${++ids}`,
    type: "message",
    role: "assistant",
    model: "scripted",
    content,
    stop_reason: stop ?? (content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn"),
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  } as unknown as Anthropic.Beta.BetaMessage;
}

type Step = (messages: Msg[]) => Block[] | Anthropic.Beta.BetaMessage;

function scripted(...steps: Step[]): PlannerModel & { calls: Msg[][] } {
  const calls: Msg[][] = [];
  const model = (async ({ messages }) => {
    calls.push(structuredClone(messages));
    const step = steps[calls.length - 1];
    if (!step) throw new Error("script ran out of steps");
    const out = step(messages);
    return Array.isArray(out) ? message(out) : out;
  }) as PlannerModel & { calls: Msg[][] };
  model.calls = calls;
  return model;
}

/** A plan slot, as the model writes it in draft_plan. */
const slot = (
  id: string,
  role: "origin" | "stop" | "destination",
  source: "here" | "named" | "category",
  query: string | null = null,
  kind: string | null = null,
) => ({ slot: id, role, source, query, kind, required: true, visit_minutes: null });

/** A plan with no constraints: fixed order, fastest. */
const NO_CONSTRAINTS = {
  order: "fixed",
  order_rules: [],
  constraints: { arrive_by: null, max_detour_minutes: null, open_on_arrival: "ignore" },
  objective: "fastest",
};

const draftPlan = (mode: string, ...slots: ReturnType<typeof slot>[]) =>
  toolUse("draft_plan", { summary: "Test trip", mode, slots, ...NO_CONSTRAINTS });

/** here → coffee → Avalon Mall, by car. */
const COFFEE_PLAN = () =>
  draftPlan(
    "drive",
    slot("s1", "origin", "here"),
    slot("s2", "stop", "category", "coffee", "coffee"),
    slot("s3", "destination", "named", "Avalon Mall"),
  );

/** here → Signal Hill. */
const HILL_PLAN = (mode = "drive") =>
  draftPlan(mode, slot("s1", "origin", "here"), slot("s2", "destination", "named", "Signal Hill"));

/** Every tool result the model has been sent, parsed. */
function results(messages: Msg[]) {
  return messages.flatMap((m) =>
    m.role === "user" && Array.isArray(m.content)
      ? m.content.flatMap((b) =>
          b.type === "tool_result"
            ? [{ isError: !!b.is_error, body: JSON.parse(String(b.content)) }]
            : [],
        )
      : [],
  );
}

/** The ref the registry gave a place, found by name in what the model was sent. */
function refOf(messages: Msg[], name: string): string {
  for (const { body } of results(messages)) {
    for (const p of [...(body.matches ?? []), ...(body.places ?? [])]) {
      if (p.untrusted_text.name === name) return p.ref;
    }
  }
  throw new Error(`no ref for ${name}`);
}

function setup(
  model: PlannerModel | undefined,
  overrides: Partial<PlannerOptions> = {},
  deps: Partial<PlannerDeps> = {},
) {
  const saveTrip = vi.fn<TripSaver>(async () => "trip-1");
  const route = vi.fn(async (req: RouteRequest) => fakeRoute(req));
  const traces: PlannerTrace[] = [];
  const planner = createPlanner({
    model,
    sessions: new SessionStore({ ttlMs: 60_000, maxSessions: 10 }),
    geocode: fakeGeocode,
    route,
    saveTrip,
    trace: async (t) => {
      traces.push(t);
    },
    options: { ...OPTIONS, ...overrides },
    ...deps,
  });
  return { planner, saveTrip, route, traces };
}

/** The happy path: find the mall and a coffee stop, estimate, route, propose. */
const PLAN_STEPS: Step[] = [
  () => [
    COFFEE_PLAN(),
    toolUse("geocode_place", { slot: "s3", query: "Avalon Mall" }),
    toolUse("search_nearby_places", { slot: "s2", query: "coffee" }),
  ],
  (m) => [
    toolUse("estimate_stop_duration", { stop_ref: refOf(m, "Jumping Bean"), kind: "coffee" }),
    toolUse("compute_route", {
      stop_refs: ["here", refOf(m, "Jumping Bean"), refOf(m, "Avalon Mall")],
      mode: "drive",
    }),
  ],
  (m) => [
    text("Here's your trip: coffee first, then the mall."),
    toolUse("save_trip", {
      title: "Coffee, then the mall",
      stop_refs: ["here", refOf(m, "Jumping Bean"), refOf(m, "Avalon Mall")],
      mode: "drive",
    }),
  ],
];

// ---------------------------------------------------------------------------

describe("whose conversation it is", () => {
  it("is a guest's until they sign in, then only that user's", async () => {
    const { planner, saveTrip } = setup(scripted(...PLAN_STEPS, ...PLAN_STEPS));
    const guest = await planner.turn({ message: "Signal Hill", here: HERE });
    const id = guest.proposal!.id;
    // Signing in to save: the guest's plan becomes theirs.
    await planner.confirm(id, guest.sessionId, USER);
    expect(saveTrip.mock.calls[0]![0]).toBe(USER);

    // Someone else with both ids (or the same browser, signed out) finds nothing.
    const gone = { kind: "not_found" };
    await expect(planner.confirm(id, guest.sessionId, "user-2")).rejects.toMatchObject(gone);
    await expect(planner.reject(id, guest.sessionId)).rejects.toMatchObject(gone);
    expect(saveTrip).toHaveBeenCalledOnce();
    // And their message starts a new conversation instead of reading this one.
    const other = await planner.turn(
      { message: "Signal Hill", sessionId: guest.sessionId, here: HERE },
      { userId: "user-2" },
    );
    expect(other.sessionId).not.toBe(guest.sessionId);
  });
});

describe("changing a trip under way", () => {
  // SYNTHETIC trip: left the mall, heading for coffee, then Signal Hill.
  const TRIP_ID = "33333333-3333-4333-8333-333333333333";
  const stopOf = (name: keyof typeof PLACES, dwellMinutes: number | null) => {
    const { id, ...p } = PLACES[name]![0]!;
    return { ...p, provider: "photon" as const, providerId: id, dwellMinutes };
  };
  const TRIP: RunningTrip = {
    id: TRIP_ID,
    title: "Coffee, then the hill",
    version: 3,
    mode: "drive",
    avoid: [],
    deadlineAt: null,
    stops: [stopOf("avalon mall", null), stopOf("coffee", 15), stopOf("signal hill", null)],
  };
  const change = { tripId: TRIP_ID, next: 1 };
  const ask = { message: "Skip the coffee.", here: HERE, change };
  const SKIP: Step[] = [
    () => [
      draftPlan(
        "drive",
        slot("s1", "origin", "here"),
        slot("s3", "destination", "named", "Signal Hill"),
      ),
    ],
    () => [toolUse("compute_route", { stop_refs: ["here", "p2"], mode: "drive" })],
    () => [
      toolUse("save_trip", {
        title: "To the hill",
        stop_refs: ["here", "p2"],
        mode: "drive",
        note: "Straight to Signal Hill.",
      }),
    ],
  ];
  function changing(model: ReturnType<typeof scripted>, trip: { now: RunningTrip | null }) {
    const loadRunningTrip = vi.fn(async (userId: string) => (userId === USER ? trip.now : null));
    const s = setup(model, {}, { loadRunningTrip });
    return { ...s, loadRunningTrip };
  }

  it("starts from the stops ahead and proposes a change to that trip, not a new one", async () => {
    fakeGeocode.mockClear();
    const model = scripted(...SKIP);
    const { planner, saveTrip } = changing(model, { now: TRIP });
    const res = await planner.turn(ask, { userId: USER });
    expect(fakeGeocode).not.toHaveBeenCalled();
    expect(res.plan?.version).toBe(2);
    expect(res.proposal!.stops.map((s) => s.name)).toEqual(["Your location", "Signal Hill"]);
    expect(res.proposal!.change).toEqual({
      ...change,
      version: 3,
      added: [],
      removed: ["Jumping Bean"],
      reordered: false,
    });
    // What the model was told: the stops ahead only, their names marked as outside text.
    const note = String(model.calls[0]![0]!.content);
    expect(note).toContain('"untrusted_text":{"name":"Jumping Bean"');
    expect(note).not.toContain("Avalon Mall");
    await planner.confirm(res.proposal!.id, res.sessionId, USER);
    expect(saveTrip.mock.calls[0]![1].change).toMatchObject({ tripId: TRIP_ID, version: 3 });
  });

  it("reads the trip again when it has moved on, and drops offers made before that", async () => {
    const trip = { now: TRIP as RunningTrip | null };
    const model = scripted(
      ...SKIP,
      () => [text("Anything else?")],
      () => [text("Sure.")],
    );
    const { planner } = changing(model, trip);
    const first = await planner.turn(ask, { userId: USER });
    const again = { ...ask, sessionId: first.sessionId };
    await planner.turn({ ...again, message: "Thanks." }, { userId: USER });
    expect(String(model.calls[3]!.at(-1)!.content)).not.toContain("untrusted_text");
    // At the coffee now: only the hill is left.
    await planner.turn({ ...again, change: { ...change, next: 2 } }, { userId: USER });
    expect(String(model.calls[4]!.at(-1)!.content)).toContain("Signal Hill");
    await expect(planner.confirm(first.proposal!.id, first.sessionId, USER)).rejects.toMatchObject({
      kind: "expired",
    });
  });

  it("only opens the traveller's own trip while it's under way", async () => {
    const { planner } = changing(scripted(), { now: TRIP });
    await expect(planner.turn(ask, { userId: "user-2" })).rejects.toMatchObject({
      kind: "trip_changed",
    });
    await expect(planner.turn(ask)).rejects.toMatchObject({ kind: "not_found" });
    const over = changing(scripted(), { now: null });
    await expect(over.planner.turn(ask, { userId: USER })).rejects.toMatchObject({
      kind: "trip_changed",
    });
  });

  it("won't plan the rest of it from somewhere else", async () => {
    const model = scripted(
      () => [
        draftPlan(
          "drive",
          slot("s1", "origin", "named", "Avalon Mall"),
          slot("s3", "destination", "named", "Signal Hill"),
        ),
      ],
      () => [text("Where are you?")],
    );
    const { planner } = changing(model, { now: TRIP });
    await planner.turn(ask, { userId: USER });
    expect(results(model.calls[1]!)[0]).toMatchObject({ isError: true });
  });

  it("says so when the trip changed between the offer and Confirm", async () => {
    const { planner, saveTrip } = changing(scripted(...SKIP), { now: TRIP });
    const res = await planner.turn(ask, { userId: USER });
    saveTrip.mockRejectedValueOnce(new TripMovedOn());
    await expect(planner.confirm(res.proposal!.id, res.sessionId, USER)).rejects.toMatchObject({
      kind: "trip_changed",
    });
  });

  it("doesn't take a time in a stop's name as evidence", async () => {
    const boastful = { ...TRIP.stops[1]!, name: "Only 40 min away Café" };
    const model = scripted(() => [text("It's a 40 minute drive.")]);
    const { planner } = changing(model, {
      now: { ...TRIP, stops: [TRIP.stops[0]!, boastful, TRIP.stops[2]!] },
    });
    expect((await planner.turn(ask, { userId: USER })).reply).not.toContain("40");
  });

  it("plans a new trip again once the message isn't about that one", async () => {
    const model = scripted(...SKIP, ...PLAN_STEPS);
    const { planner } = changing(model, { now: TRIP });
    const first = await planner.turn(ask, { userId: USER });
    const res = await planner.turn(
      { message: "Coffee, then the mall", sessionId: first.sessionId, here: HERE },
      { userId: USER },
    );
    expect(res.proposal!.change).toBeUndefined();
  });
});

describe("planner: numeric grounding of the reply", () => {
  /** PLAN_STEPS, but the model's last reply is the given text. */
  const planWithReply = (reply: string): Step[] => [
    ...PLAN_STEPS.slice(0, 2),
    (m) => [
      text(reply),
      toolUse("save_trip", {
        title: "Coffee, then the mall",
        stop_refs: ["here", refOf(m, "Jumping Bean"), refOf(m, "Avalon Mall")],
        mode: "drive",
      }),
    ],
  ];

  it("keeps a reply whose numbers come from the tools", async () => {
    const reply = `About 10 minutes of driving, plus ${DWELL_MINUTES.coffee} min for coffee.`;
    const { planner, traces } = setup(scripted(...planWithReply(reply)));
    const res = await planner.turn({ message: "Coffee then Avalon Mall", here: HERE });
    expect(res.reply).toBe(reply);
    expect(traces.at(-1)!.replyCheck).toEqual({ numbers: 2, ungrounded: 0, replaced: false });
  });

  it("replaces a reply that states a travel time no tool returned, and keeps the proposal", async () => {
    const { planner, traces } = setup(scripted(...planWithReply("It's a 40 minute drive.")));
    const res = await planner.turn({ message: "Coffee then Avalon Mall", here: HERE });
    expect(res.reply).not.toContain("40");
    expect(res.reply).toMatch(/Confirm it to save it/);
    expect(res.proposal?.route.durationSeconds).toBe(600);
    expect(traces.at(-1)!.replyCheck).toEqual({ numbers: 1, ungrounded: 1, replaced: true });
  });

  it("checks a clarification question the same way", async () => {
    const model = scripted(
      () => [COFFEE_PLAN(), toolUse("search_nearby_places", { slot: "s2", query: "coffee" })],
      (m) => [
        toolUse("ask_clarification", {
          question: "Jumping Bean is 3 km away. That one?",
          option_refs: [refOf(m, "Jumping Bean")],
          offer_location: false,
        }),
      ],
    );
    const res = await setup(model).planner.turn({ message: "Coffee then the mall", here: HERE });
    expect(res.clarification?.question).toBe("Which of these did you mean?");
    expect(res.reply).toBe("Which of these did you mean?");
  });

  it("treats a time the traveller gave as grounded", async () => {
    const model = scripted(() => [text("Sure, I'll plan for arriving by 5 pm. Where from?")]);
    const res = await setup(model).planner.turn({ message: "Get me to the mall by 5" });
    expect(res.reply).toBe("Sure, I'll plan for arriving by 5 pm. Where from?");
  });
});

describe("planner: multi-step plan and confirmation", () => {
  it("plans across several tool calls and proposes a trip built only from tool results", async () => {
    const model = scripted(...PLAN_STEPS);
    const { planner, saveTrip, route } = setup(model);

    const res = await planner.turn({ message: "Coffee then Avalon Mall", here: HERE });

    expect(res.source).toBe("ai");
    expect(res.reply).toBe("Here's your trip: coffee first, then the mall.");
    const p = res.proposal!;
    expect(p.status).toBe("pending");
    expect(p.stops.map((s) => s.name)).toEqual(["Your location", "Jumping Bean", "Avalon Mall"]);
    // Coordinates come from the geocoder, dwell from the fixed table, times from the router.
    expect(p.stops[2]).toMatchObject({ lat: 47.5613, lng: -52.7539, dwellMinutes: null });
    expect(p.stops[1]!.dwellMinutes).toBe(DWELL_MINUTES.coffee);
    expect(p.route.durationSeconds).toBe(600);
    // compute_route and save_trip share one routing call.
    expect(route).toHaveBeenCalledTimes(1);
    // The step list shows the model calls and each tool, in order.
    expect(res.steps.filter((s) => s.kind === "tool").map((s) => s.name)).toEqual([
      "draft_plan",
      "geocode_place",
      "search_nearby_places",
      "estimate_stop_duration",
      "compute_route",
      "save_trip",
    ]);
    // Proposing saves nothing.
    expect(saveTrip).not.toHaveBeenCalled();
  });

  it("never shows the model coordinates", async () => {
    const model = scripted(...PLAN_STEPS);
    await setup(model).planner.turn({ message: "Coffee then Avalon Mall", here: HERE });
    const sent = JSON.stringify(model.calls.at(-1));
    expect(sent).not.toContain("47.5613");
    expect(sent).not.toContain("-52.7539");
  });

  it("saves only on confirm, once, even if confirmed twice", async () => {
    const { planner, saveTrip } = setup(scripted(...PLAN_STEPS));
    const res = await planner.turn({ message: "Coffee then Avalon Mall", here: HERE });
    const id = res.proposal!.id;

    const first = await planner.confirm(id, res.sessionId, USER);
    const again = await planner.confirm(id, res.sessionId, USER);
    expect(first.tripId).toBe("trip-1");
    expect(again.tripId).toBe("trip-1");
    expect(saveTrip).toHaveBeenCalledTimes(1);
    expect(first.proposal.status).toBe("confirmed");
    await expect(planner.reject(id, res.sessionId, USER)).rejects.toMatchObject({
      kind: "already_resolved",
    });
  });

  it("rejecting discards the plan and tells the model next turn", async () => {
    const model = scripted(...PLAN_STEPS, () => [text("Okay, what would you like instead?")]);
    const { planner, saveTrip } = setup(model);
    const res = await planner.turn({ message: "Coffee then Avalon Mall", here: HERE });
    await planner.reject(res.proposal!.id, res.sessionId);
    await expect(planner.confirm(res.proposal!.id, res.sessionId, USER)).rejects.toMatchObject({
      kind: "already_resolved",
    });
    await planner.turn({ message: "Never mind", sessionId: res.sessionId });
    expect(JSON.stringify(model.calls.at(-1)!.at(-1))).toContain("rejected the proposed trip");
    expect(saveTrip).not.toHaveBeenCalled();
  });

  it("an expired proposal can't be confirmed", async () => {
    let clock = new Date("2026-12-22T12:00:00Z");
    const planner = createPlanner({
      model: scripted(...PLAN_STEPS),
      sessions: new SessionStore({ ttlMs: 60 * 60_000, maxSessions: 10 }),
      geocode: fakeGeocode,
      route: async (r) => fakeRoute(r),
      saveTrip: async () => "trip-1",
      options: OPTIONS,
      now: () => clock,
    });
    const res = await planner.turn({ message: "Coffee then Avalon Mall", here: HERE });
    clock = new Date(clock.getTime() + OPTIONS.proposalTtlMs + 1);
    await expect(planner.confirm(res.proposal!.id, res.sessionId, USER)).rejects.toMatchObject({
      kind: "expired",
    });
  });

  it("asks instead of guessing when a named place is ambiguous", async () => {
    const model = scripted(
      () => [
        draftPlan(
          "drive",
          slot("s1", "origin", "named", "Signal Hill"),
          slot("s2", "destination", "named", "Avalon Mall"),
        ),
        toolUse("geocode_place", { slot: "s2", query: "Avalon Mall" }),
      ],
      (m) => [
        toolUse("ask_clarification", {
          question: "Which Avalon Mall stop do you mean?",
          option_refs: [refOf(m, "Avalon Mall"), refOf(m, "Avalon Mall - Upper Stop")],
        }),
      ],
    );
    const res = await setup(model).planner.turn({ message: "Take me to Avalon Mall" });
    expect(res.proposal).toBeUndefined();
    expect(res.clarification!.options.map((o) => o.name)).toEqual([
      "Avalon Mall",
      "Avalon Mall - Upper Stop",
    ]);
  });
});

describe("planner: failed-tool recovery and bounded retries", () => {
  it("retries a transient tool failure once, invisibly to the model", async () => {
    const model = scripted(...PLAN_STEPS);
    const { planner } = setup(model, { faults: { geocode_place: 1 } });
    const res = await planner.turn({ message: "Coffee then Avalon Mall", here: HERE });
    expect(res.proposal).toBeDefined();
    const geocode = res.steps.find((s) => s.name === "geocode_place")!;
    expect(geocode).toMatchObject({ ok: true, attempts: 2 });
  });

  it("returns a typed error when retries run out, and the model recovers", async () => {
    const model = scripted(
      () => [HILL_PLAN("walk"), toolUse("geocode_place", { slot: "s2", query: "Signal Hill" })],
      // Sees the error, tries again, and carries on.
      (m) => {
        expect(results(m).at(-1)).toMatchObject({
          isError: true,
          body: { error: "upstream", attempts: 2 },
        });
        return [toolUse("geocode_place", { slot: "s2", query: "Signal Hill" })];
      },
      (m) => [
        toolUse("compute_route", { stop_refs: ["here", refOf(m, "Signal Hill")], mode: "walk" }),
      ],
      (m) => [
        toolUse("save_trip", {
          title: "Walk to Signal Hill",
          stop_refs: ["here", refOf(m, "Signal Hill")],
          mode: "walk",
        }),
      ],
    );
    const { planner } = setup(model, { faults: { geocode_place: 2 } });
    const res = await planner.turn({ message: "Walk to Signal Hill", here: HERE });

    const geocodes = res.steps.filter((s) => s.name === "geocode_place");
    expect(geocodes.map((s) => [s.ok, s.attempts])).toEqual([
      [false, 2],
      [true, 1],
    ]);
    expect(res.proposal!.mode).toBe("walk");
  });

  it("reports routing as unavailable instead of inventing times", async () => {
    const model = scripted(
      () => [HILL_PLAN(), toolUse("geocode_place", { slot: "s2", query: "Signal Hill" })],
      (m) => [
        toolUse("compute_route", { stop_refs: ["here", refOf(m, "Signal Hill")], mode: "drive" }),
      ],
      (m) => {
        expect(results(m).at(-1)).toMatchObject({ isError: true, body: { error: "unavailable" } });
        return [text("Routing isn't available right now, so I can't plan this trip.")];
      },
    );
    const planner = createPlanner({
      model,
      sessions: new SessionStore({ ttlMs: 60_000, maxSessions: 10 }),
      geocode: fakeGeocode,
      options: OPTIONS,
    });
    const res = await planner.turn({ message: "Drive to Signal Hill", here: HERE });
    expect(res.proposal).toBeUndefined();
    expect(res.steps.find((s) => s.name === "compute_route")).toMatchObject({
      ok: false,
      attempts: 1,
    });
  });
});

describe("planner: the backend validates every tool call", () => {
  async function lastResult(call: Block) {
    const model = scripted(
      () => [HILL_PLAN(), toolUse("geocode_place", { slot: "s2", query: "Signal Hill" })],
      () => [call],
      () => [text("done")],
    );
    await setup(model).planner.turn({ message: "x", here: HERE });
    return results(model.calls[2]!).at(-1)!;
  }

  it.each([
    ["a tool that isn't on the allow-list", toolUse("delete_all_trips", {}), "unknown_tool"],
    [
      "a made-up place ref",
      toolUse("compute_route", { stop_refs: ["here", "p99"], mode: "drive" }),
      "unknown_ref",
    ],
    [
      "a single stop",
      toolUse("compute_route", { stop_refs: ["here"], mode: "drive" }),
      "invalid_args",
    ],
    [
      "coordinates instead of refs",
      toolUse("compute_route", {
        stop_refs: ["here", "p1"],
        mode: "drive",
        destination: { lat: 1, lng: 2 },
      }),
      "invalid_args",
    ],
    [
      "an unknown travel mode",
      toolUse("compute_route", { stop_refs: ["here", "p1"], mode: "teleport" }),
      "invalid_args",
    ],
    [
      "a dwell kind outside the table",
      toolUse("estimate_stop_duration", { stop_ref: "p1", kind: "spa_day" }),
      "invalid_args",
    ],
    [
      "the same stop twice in a row",
      toolUse("save_trip", { title: "x", stop_refs: ["p1", "p1"], mode: "drive" }),
      "invalid_args",
    ],
  ])("rejects %s", async (_label, call, code) => {
    expect(await lastResult(call)).toMatchObject({ isError: true, body: { error: code } });
  });

  it("offers the model only allow-listed tools, with just the plan strict", () => {
    expect(TOOL_DEFINITIONS.map((t) => t.name).sort()).toEqual([
      "ask_clarification",
      "compute_route",
      "draft_plan",
      "estimate_stop_duration",
      "geocode_place",
      "offer_preference",
      "optimize_trip",
      "save_trip",
      "search_nearby_places",
    ]);
    for (const t of TOOL_DEFINITIONS) {
      // More strict tools than this and the API refuses the request (DECISIONS 59).
      expect(t.strict).toBe(t.name === "draft_plan" ? true : undefined);
      expect(t.input_schema).toMatchObject({ additionalProperties: false });
    }
  });
});

describe("planner: offering to share the location", () => {
  const askStart = (offer: boolean) => () => [
    toolUse("ask_clarification", {
      question: "Where will you be starting from?",
      option_refs: [],
      offer_location: offer,
    }),
  ];

  it('offers it when a plan needed "here" and none was shared', async () => {
    const model = scripted(() => [HILL_PLAN()], askStart(false));
    const res = await setup(model).planner.turn({ message: "Take me to Signal Hill" });
    expect(res.clarification?.question).toMatch(/starting from/);
    expect(res.askLocation).toBe(true);
  });

  it("offers it when the model asks for the start before drafting", async () => {
    const res = await setup(scripted(askStart(true))).planner.turn({ message: "Signal Hill" });
    expect(res.askLocation).toBe(true);
  });

  it("offers it when the model answers in plain text after the plan was refused", async () => {
    const model = scripted(
      () => [HILL_PLAN()],
      () => [text("Where are you starting from?")],
    );
    const res = await setup(model).planner.turn({ message: "Take me to Signal Hill" });
    expect(res.askLocation).toBe(true);
  });

  it("doesn't offer it for other questions, or once a location is shared", async () => {
    const other = await setup(scripted(askStart(false))).planner.turn({ message: "x" });
    expect(other.askLocation).toBeUndefined();

    const shared = await setup(scripted(askStart(true))).planner.turn({
      message: "x",
      here: HERE,
    });
    expect(shared.askLocation).toBeUndefined();
  });
});

describe("planner: the typed plan comes first", () => {
  /** Runs one batch of calls as the model's first step and returns their results. */
  async function firstResults(calls: Block[], here = true) {
    const model = scripted(
      () => calls,
      () => [text("done")],
    );
    await setup(model).planner.turn({ message: "x", ...(here && { here: HERE }) });
    return results(model.calls[1]!);
  }

  it("refuses any lookup before a plan exists", async () => {
    const [r] = await firstResults([
      toolUse("geocode_place", { slot: "s1", query: "Signal Hill" }),
    ]);
    expect(r).toMatchObject({ isError: true, body: { error: "plan_required" } });
  });

  it.each([
    [
      "the destination first",
      [slot("s1", "destination", "here"), slot("s2", "origin", "named", "Signal Hill")],
      /role must be origin/,
    ],
    [
      "a stop without a kind",
      [
        slot("s1", "origin", "here"),
        slot("s2", "stop", "category", "coffee"),
        slot("s3", "destination", "named", "Signal Hill"),
      ],
      /needs a kind/,
    ],
    [
      "a search slot without a query",
      [slot("s1", "origin", "here"), slot("s2", "destination", "named")],
      /needs a query/,
    ],
    [
      "the same place as origin and destination with nothing between",
      [
        slot("s1", "origin", "named", "Signal Hill"),
        slot("s2", "destination", "named", "signal hill"),
      ],
      /same place/,
    ],
    [
      "repeated slot ids",
      [slot("s1", "origin", "here"), slot("s1", "destination", "named", "Signal Hill")],
      /unique/,
    ],
  ])("rejects a plan with %s", async (_label, slots, message) => {
    const [r] = await firstResults([draftPlan("drive", ...slots)]);
    expect(r).toMatchObject({ isError: true, body: { error: "invalid_plan" } });
    expect(r!.body.message).toMatch(message);
  });

  it('rejects "here" when the traveller hasn\'t shared their location', async () => {
    const [r] = await firstResults([HILL_PLAN()], false);
    expect(r).toMatchObject({ isError: true, body: { error: "needs_location" } });
    expect(r!.body.message).toMatch(/hasn't shared their location/);
  });

  it("checks the plan before the searches sent with it, whatever the order", async () => {
    const [geocode, search, plan] = await firstResults([
      toolUse("geocode_place", { slot: "s3", query: "Avalon Mall" }),
      toolUse("search_nearby_places", { slot: "s2", query: "coffee" }),
      COFFEE_PLAN(),
    ]);
    expect([geocode!.isError, search!.isError, plan!.isError]).toEqual([false, false, false]);
    expect(plan!.body).toMatchObject({ status: "accepted", plan_version: 1 });
  });

  it("returns the plan with the answer, each slot filled by the proposed stop", async () => {
    const res = await setup(scripted(...PLAN_STEPS)).planner.turn({
      message: "Coffee then Avalon Mall",
      here: HERE,
    });
    expect(res.plan).toMatchObject({ version: 1, mode: "drive" });
    expect(res.plan!.slots.map((s) => [s.slot, s.status, s.place])).toEqual([
      ["s1", "chosen", "Your location"],
      ["s2", "chosen", "Jumping Bean"],
      ["s3", "chosen", "Avalon Mall"],
    ]);
  });

  /** After the plan and its searches, what the server says to a route or estimate. */
  async function afterSearch(call: (m: Msg[]) => Block) {
    const model = scripted(
      PLAN_STEPS[0]!,
      (m) => [call(m)],
      () => [text("done")],
    );
    await setup(model).planner.turn({ message: "Coffee then Avalon Mall", here: HERE });
    return results(model.calls[2]!).at(-1)!;
  }

  it.each([
    ["drops a planned stop", (m: Msg[]) => ["here", refOf(m, "Avalon Mall")], "drive", /3 slots/],
    [
      "puts stops out of plan order",
      (m: Msg[]) => ["here", refOf(m, "Avalon Mall"), refOf(m, "Jumping Bean")],
      "drive",
      /doesn't fill slot s2/,
    ],
    [
      "uses a different mode",
      (m: Msg[]) => ["here", refOf(m, "Jumping Bean"), refOf(m, "Avalon Mall")],
      "walk",
      /says drive/,
    ],
  ])("rejects a route that %s", async (_label, refs, mode, message) => {
    const r = await afterSearch((m) => toolUse("compute_route", { stop_refs: refs(m), mode }));
    expect(r).toMatchObject({ isError: true, body: { error: "plan_mismatch" } });
    expect(r.body.message).toMatch(message);
  });

  it("rejects a proposal that doesn't match the plan", async () => {
    const r = await afterSearch((m) =>
      toolUse("save_trip", {
        title: "x",
        stop_refs: ["here", refOf(m, "Avalon Mall")],
        mode: "drive",
      }),
    );
    expect(r).toMatchObject({ isError: true, body: { error: "plan_mismatch" } });
  });

  it("rejects a stop estimate whose kind differs from the plan", async () => {
    const r = await afterSearch((m) =>
      toolUse("estimate_stop_duration", { stop_ref: refOf(m, "Jumping Bean"), kind: "restaurant" }),
    );
    expect(r).toMatchObject({ isError: true, body: { error: "plan_mismatch" } });
    expect(r.body.message).toMatch(/coffee stop/);
  });

  it("accepts a revised plan, keeping places already found for unchanged slots", async () => {
    const model = scripted(
      () => [
        draftPlan(
          "drive",
          slot("s1", "origin", "here"),
          slot("s2", "destination", "named", "Avalon Mall"),
        ),
        toolUse("geocode_place", { slot: "s2", query: "Avalon Mall" }),
      ],
      // The traveller's request needs a coffee stop too: revise, keeping s2.
      () => [
        draftPlan(
          "drive",
          slot("s1", "origin", "here"),
          slot("s3", "stop", "category", "coffee", "coffee"),
          slot("s2", "destination", "named", "Avalon Mall"),
        ),
        toolUse("search_nearby_places", { slot: "s3", query: "coffee" }),
      ],
      (m) => [
        toolUse("save_trip", {
          title: "Coffee, then the mall",
          stop_refs: ["here", refOf(m, "Jumping Bean"), refOf(m, "Avalon Mall")],
          mode: "drive",
        }),
      ],
    );
    const res = await setup(model).planner.turn({ message: "Avalon Mall", here: HERE });
    expect(res.proposal!.stops.map((s) => s.name)).toEqual([
      "Your location",
      "Jumping Bean",
      "Avalon Mall",
    ]);
    expect(res.plan!.version).toBe(2);
    expect(res.steps.filter((s) => s.name === "draft_plan").map((s) => s.detail)).toEqual([
      "v1: 2 slots",
      "v2: 3 slots (revised)",
    ]);
  });

  it("keeps the plan across a clarification", async () => {
    const model = scripted(
      () => [
        draftPlan(
          "drive",
          slot("s1", "origin", "here"),
          slot("s2", "destination", "named", "Avalon Mall"),
        ),
        toolUse("geocode_place", { slot: "s2", query: "Avalon Mall" }),
      ],
      (m) => [
        toolUse("ask_clarification", {
          question: "Which one?",
          option_refs: [refOf(m, "Avalon Mall"), refOf(m, "Avalon Mall - Upper Stop")],
        }),
      ],
      // Next turn: the traveller picked one; no new plan needed.
      (m) => [
        toolUse("save_trip", {
          title: "To the mall",
          stop_refs: ["here", refOf(m, "Avalon Mall - Upper Stop")],
          mode: "drive",
        }),
      ],
    );
    const { planner } = setup(model);
    const first = await planner.turn({ message: "Avalon Mall", here: HERE });
    expect(first.plan!.slots.map((s) => s.status)).toEqual(["found", "found"]);
    const second = await planner.turn({ message: "The upper stop", sessionId: first.sessionId });
    expect(second.proposal!.stops[1]!.name).toBe("Avalon Mall - Upper Stop");
    expect(second.plan!.version).toBe(1);
  });

  it("closes the plan once its trip is confirmed", async () => {
    const model = scripted(
      ...PLAN_STEPS,
      (m) => [
        toolUse("compute_route", {
          stop_refs: ["here", refOf(m, "Jumping Bean"), refOf(m, "Avalon Mall")],
          mode: "drive",
        }),
      ],
      () => [text("Where to next?")],
    );
    const { planner } = setup(model);
    const res = await planner.turn({ message: "Coffee then Avalon Mall", here: HERE });
    await planner.confirm(res.proposal!.id, res.sessionId, USER);
    const next = await planner.turn(
      { message: "Same again", sessionId: res.sessionId },
      { userId: USER },
    );
    expect(results(model.calls.at(-1)!).at(-1)).toMatchObject({
      isError: true,
      body: { error: "plan_required" },
    });
    expect(next.plan).toBeUndefined();
  });
});

describe("planner: fallbacks keep the user's request", () => {
  it("falls back to the Directions form when no model is configured", async () => {
    const res = await setup(undefined).planner.turn({ message: "Take me to Signal Hill" });
    expect(res).toMatchObject({ source: "fallback", fallbackReason: "not_configured" });
    expect(res.prefill).toEqual(["Signal Hill"]);
  });

  it("falls back on a model timeout and leaves the conversation as it was", async () => {
    const model = scripted(
      () => [HILL_PLAN(), toolUse("geocode_place", { slot: "s2", query: "Signal Hill" })],
      () => {
        throw new Anthropic.APIConnectionTimeoutError();
      },
      () => [text("Hello again.")],
    );
    const { planner } = setup(model);
    const res = await planner.turn({ message: "Take me to Signal Hill" });
    expect(res).toMatchObject({ source: "fallback", fallbackReason: "timeout" });
    expect(res.prefill).toEqual(["Signal Hill"]);

    // The failed turn left nothing behind: the next turn starts from an empty history.
    await planner.turn({ message: "hi", sessionId: res.sessionId });
    expect(model.calls[2]).toHaveLength(1);
  });

  it("stops at the step limit", async () => {
    const loop: Step = () => [toolUse("geocode_place", { slot: "s2", query: "Signal Hill" })];
    const { planner } = setup(scripted(loop, loop, loop), { maxSteps: 2 });
    const res = await planner.turn({ message: "Signal Hill" });
    expect(res).toMatchObject({ source: "fallback", fallbackReason: "step_limit" });
  });

  it("falls back when the reply was cut off, and doesn't keep the half-turn", async () => {
    for (const stop of ["max_tokens", "model_context_window_exceeded"] as const) {
      const model = scripted(
        () => message([text("Here's your trip: first")], stop),
        () => [text("Where from?")],
      );
      const { planner } = setup(model);
      const res = await planner.turn({ message: "Coffee then the mall" });
      expect(res).toMatchObject({ source: "fallback", fallbackReason: "error" });
      expect(res.reply).not.toContain("first");
      await planner.turn({ message: "try again", sessionId: res.sessionId });
      expect(JSON.stringify(model.calls[1])).not.toContain("Here's your trip");
    }
  });

  it("falls back when the model declines", async () => {
    const { planner } = setup(scripted(() => message([], "refusal")));
    const res = await planner.turn({ message: "something it won't do" });
    expect(res).toMatchObject({ source: "fallback", fallbackReason: "refusal" });
  });
});

describe("planner HTTP endpoints", () => {
  it("POST /api/plan validates the body", async () => {
    const { planner } = setup(undefined);
    const app = createApp({ demoUser, planner });
    expect((await request(app).post("/api/plan").send({ message: "" })).status).toBe(400);
    expect(
      (await request(app).post("/api/plan").send({ message: "hi", sessionId: "nope" })).status,
    ).toBe(400);
    const ok = await request(app).post("/api/plan").send({ message: "Take me to Signal Hill" });
    expect(ok.status).toBe(200);
    expect(ok.body.source).toBe("fallback");
  });

  it("confirm and reject return readable errors for unknown proposals", async () => {
    const app = createApp({ demoUser, planner: setup(undefined).planner });
    const id = "00000000-0000-4000-8000-000000000000";
    const res = await request(app)
      .post(`/api/plan/proposals/${id}/confirm`)
      .set("Idempotency-Key", "test-key-0001")
      .send({ sessionId: id });
    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/no longer available/);
  });

  it("confirms a proposal over HTTP", async () => {
    const { planner, saveTrip } = setup(scripted(...PLAN_STEPS));
    const app = createApp({ demoUser, planner });
    const plan = await request(app)
      .post("/api/plan")
      .send({ message: "Coffee then Avalon Mall", here: HERE });
    const proposal = plan.body.proposal as TripProposal;
    const res = await request(app)
      .post(`/api/plan/proposals/${proposal.id}/confirm`)
      .set("Idempotency-Key", "test-key-0002")
      .send({ sessionId: plan.body.sessionId });
    expect(res.status).toBe(200);
    expect(res.body.tripId).toBe("trip-1");
    expect(saveTrip).toHaveBeenCalledOnce();
    expect(saveTrip.mock.calls[0]![2]).toMatchObject({ key: "test-key-0002" });
  });

  it("limits how often a client can confirm, apart from its planner turns", async () => {
    const app = createApp({
      demoUser,
      planner: setup(undefined).planner,
      planRateLimit: { windowMs: 60_000, limit: 1 },
      tripsRateLimit: { windowMs: 60_000, limit: 1 },
    });
    const id = "00000000-0000-4000-8000-000000000000";
    const confirm = () =>
      request(app)
        .post(`/api/plan/proposals/${id}/confirm`)
        .set("Idempotency-Key", "a-good-key-123")
        .send({ sessionId: id });
    const turn = () => request(app).post("/api/plan").send({ message: "hi" });
    expect((await turn()).status).toBe(200);
    expect((await turn()).status).toBe(429);
    expect((await confirm()).status).toBe(404); // reached the handler: no such proposal
    expect((await confirm()).status).toBe(429);
  });

  it("confirm needs a valid Idempotency-Key header", async () => {
    const app = createApp({ demoUser, planner: setup(undefined).planner });
    const id = "00000000-0000-4000-8000-000000000000";
    const send = (key?: string) => {
      const req = request(app).post(`/api/plan/proposals/${id}/confirm`);
      return (key ? req.set("Idempotency-Key", key) : req).send({ sessionId: id });
    };
    expect((await send()).status).toBe(400);
    expect((await send("short")).status).toBe(400);
    expect((await send("has spaces in it")).status).toBe(400);
    expect((await send("a-good-key-123")).status).toBe(404);
  });
});

describe("planner: save_trip's note", () => {
  it("is shown as the reply when the model writes no text", async () => {
    const model = scripted(...PLAN_STEPS.slice(0, 2), (m) => [
      toolUse("save_trip", {
        title: "Coffee, then the mall",
        stop_refs: ["here", refOf(m, "Jumping Bean"), refOf(m, "Avalon Mall")],
        mode: "drive",
        note: "Coffee first, then the mall.",
      }),
    ]);
    const res = await setup(model).planner.turn({ message: "Coffee then Avalon Mall", here: HERE });
    expect(res.proposal).toBeDefined();
    expect(res.reply).toBe("Coffee first, then the mall.");
  });
});

describe("planner: idempotent confirm", () => {
  const KEY = "confirm-key-0001";

  it("confirms arriving together save once", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const saveTrip = vi.fn<TripSaver>(async () => {
      await gate;
      return "trip-1";
    });
    const planner = createPlanner({
      model: scripted(...PLAN_STEPS),
      sessions: new SessionStore({ ttlMs: 60_000, maxSessions: 10 }),
      geocode: fakeGeocode,
      route: async (r) => fakeRoute(r),
      saveTrip,
      options: OPTIONS,
    });
    const res = await planner.turn({ message: "Coffee then Avalon Mall", here: HERE });
    const a = planner.confirm(res.proposal!.id, res.sessionId, USER, KEY);
    const b = planner.confirm(res.proposal!.id, res.sessionId, USER, KEY);
    release();
    expect((await a).tripId).toBe("trip-1");
    expect((await b).tripId).toBe("trip-1");
    expect(saveTrip).toHaveBeenCalledOnce();
  });

  it("replays a recorded confirmation after a restart, without the session", async () => {
    const { planner, saveTrip } = setup(scripted(...PLAN_STEPS));
    const res = await planner.turn({ message: "Coffee then Avalon Mall", here: HERE });
    const first = await planner.confirm(res.proposal!.id, res.sessionId, USER, KEY);
    const requestHash = (saveTrip.mock.calls[0]![2] as { requestHash: string }).requestHash;

    // A new process: no sessions, but the key's response is in the database.
    const recorded = { requestHash, response: { ...first, proposal: { ...first.proposal } } };
    const restarted = createPlanner({
      sessions: new SessionStore({ ttlMs: 60_000, maxSessions: 10 }),
      geocode: fakeGeocode,
      saveTrip,
      findConfirmation: async (_user, key) => (key === KEY ? recorded : undefined),
      options: OPTIONS,
    });
    const again = await restarted.confirm(res.proposal!.id, res.sessionId, USER, KEY);
    expect(again.tripId).toBe("trip-1");
    expect(saveTrip).toHaveBeenCalledOnce();

    // The same key for a different proposal is a conflict, not a replay.
    const other = "00000000-0000-4000-8000-000000000001";
    await expect(restarted.confirm(other, res.sessionId, USER, KEY)).rejects.toMatchObject({
      kind: "idempotency_conflict",
    });
  });

  it("replays when the saver finds the key already claimed", async () => {
    const { planner } = setup(scripted(...PLAN_STEPS));
    const res = await planner.turn({ message: "Coffee then Avalon Mall", here: HERE });
    const claimedElsewhere = createPlanner({
      model: scripted(...PLAN_STEPS),
      sessions: new SessionStore({ ttlMs: 60_000, maxSessions: 10 }),
      geocode: fakeGeocode,
      route: async (r) => fakeRoute(r),
      saveTrip: async (_user, _p, claim) => {
        throw new IdempotencyReplay({
          requestHash: claim!.requestHash,
          response: { tripId: "trip-other-process", proposal: res.proposal! },
        });
      },
      options: OPTIONS,
    });
    const mine = await claimedElsewhere.turn({ message: "Coffee then Avalon Mall", here: HERE });
    const out = await claimedElsewhere.confirm(mine.proposal!.id, mine.sessionId, USER, KEY);
    expect(out.tripId).toBe("trip-other-process");
    expect(out.proposal.id).toBe(mine.proposal!.id);
    expect(out.proposal.status).toBe("confirmed");
  });
});

describe("planner: the 10 s turn deadline covers tool calls", () => {
  /** A planner whose router takes `routeMs` to answer. */
  function slowRouter(routeMs: number, turnDeadlineMs: number, model: PlannerModel) {
    const route = vi.fn(async (req: RouteRequest) => {
      await new Promise((r) => setTimeout(r, routeMs));
      return fakeRoute(req);
    });
    const sessions = new SessionStore({ ttlMs: 60_000, maxSessions: 10 });
    const planner = createPlanner({
      model,
      sessions,
      geocode: fakeGeocode,
      route,
      options: { ...OPTIONS, turnDeadlineMs },
    });
    return { planner, sessions, route };
  }

  it("falls back at the deadline when a tool is still running, and keeps the session busy until it ends", async () => {
    // The first two model calls are instant; compute_route takes 1.5 s against a 1.3 s turn.
    const { planner, sessions } = slowRouter(1_500, 1_300, scripted(...PLAN_STEPS));
    const started = performance.now();
    const res = await planner.turn({ message: "Coffee then Avalon Mall", here: HERE });
    const took = performance.now() - started;

    expect(res.source).toBe("fallback");
    expect(res.fallbackReason).toBe("deadline");
    expect(res.prefill).toBeDefined();
    expect(took).toBeLessThan(1_450);
    const unfinished = res.steps.find((s) => s.name === "compute_route");
    expect(unfinished).toMatchObject({ ok: false, detail: "deadline" });

    // The slow call still owns the session, so a new message can't interleave with it.
    const session = sessions.get(res.sessionId)!;
    expect(session.busy).toBe(true);
    await new Promise((r) => setTimeout(r, 400));
    expect(session.busy).toBe(false);
    // The failed turn left nothing in the conversation.
    expect(session.messages).toHaveLength(0);
  });

  it("doesn't start a model call that can't finish in the time left", async () => {
    const model = vi.fn(scripted(...PLAN_STEPS));
    const { planner } = slowRouter(0, 500, model);
    const res = await planner.turn({ message: "Coffee then Avalon Mall", here: HERE });
    expect(res.fallbackReason).toBe("deadline");
    expect(model).not.toHaveBeenCalled();
  });
});

describe("planner: streamed turns", () => {
  const lines = (body: string) =>
    body
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as PlanStreamEvent);

  it("streams each model and tool call as it starts and ends, then the response", async () => {
    const app = createApp({ demoUser, planner: setup(scripted(...PLAN_STEPS)).planner });
    const res = await request(app)
      .post("/api/plan")
      .set("Accept", "application/x-ndjson")
      .send({ message: "Coffee then Avalon Mall", here: HERE });

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/application\/x-ndjson/);
    const events = lines(res.text);
    const last = events.at(-1)!;
    expect(last.type).toBe("done");
    const response = (last as Extract<PlanStreamEvent, { type: "done" }>).response;
    expect(response.proposal?.status).toBe("pending");

    // Every finished step was streamed, and they're the steps the response lists.
    const streamed = events.flatMap((e) => (e.type === "step" ? [e.step] : []));
    expect(new Set(streamed.map((s) => JSON.stringify(s)))).toEqual(
      new Set(response.steps.map((s) => JSON.stringify(s))),
    );
    // Each call is announced before it finishes.
    const starts = events.filter((e) => e.type === "start");
    expect(starts).toHaveLength(response.steps.length);
    expect(events[0]).toEqual({ type: "start", kind: "model" });
    expect(events[1]).toMatchObject({ type: "step", step: { kind: "model", ok: true } });
  });

  it("sends a planner error as an event, with the status the JSON endpoint would use", async () => {
    let release!: () => void;
    let calls = 0;
    // The first turn answers at once; the second waits, so the session is busy.
    const model: PlannerModel = async () => {
      if (++calls > 1) await new Promise<void>((r) => (release = r));
      return message([text("Where to?")]);
    };
    const app = createApp({ demoUser, planner: setup(model).planner });
    const { sessionId } = (await request(app).post("/api/plan").send({ message: "hi" })).body;
    const first = request(app)
      .post("/api/plan")
      .send({ message: "again", sessionId })
      .then((r) => r);
    await new Promise((r) => setTimeout(r, 50));
    const second = await request(app)
      .post("/api/plan")
      .set("Accept", "application/x-ndjson")
      .send({ message: "hello", sessionId });
    expect(lines(second.text)).toEqual([
      { type: "error", status: 409, error: "Still working on your last message." },
    ]);
    release();
    expect((await first).status).toBe(200);
  });

  it("keeps the plain JSON response for clients that don't ask for a stream", async () => {
    const app = createApp({ demoUser, planner: setup(scripted(...PLAN_STEPS)).planner });
    const res = await request(app)
      .post("/api/plan")
      .send({ message: "Coffee then Avalon Mall", here: HERE });
    expect(res.headers["content-type"]).toMatch(/application\/json/);
    expect(res.body.proposal.status).toBe("pending");
  });

  it("stops the turn and its model call when the traveller goes away", async () => {
    let seen: AbortSignal | undefined;
    const model: PlannerModel = ({ signal }) =>
      new Promise((_, reject) => {
        seen = signal;
        signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    const { planner } = setup(model);
    const gone = new AbortController();
    const turn = planner.turn({ message: "Take me to Signal Hill" }, { signal: gone.signal });
    await new Promise((r) => setTimeout(r, 10));
    gone.abort();
    await expect(turn).rejects.toMatchObject({ kind: "cancelled" });
    expect(seen?.aborted).toBe(true);
  });

  it("reports progress to a listener without letting a broken one break the turn", async () => {
    const { planner } = setup(scripted(...PLAN_STEPS));
    const seen: string[] = [];
    const res = await planner.turn(
      { message: "Coffee then Avalon Mall", here: HERE },
      {
        onEvent: (e) => {
          seen.push(
            e.type === "start" ? `start ${e.name ?? e.kind}` : `step ${e.step.name ?? e.step.kind}`,
          );
          throw new Error("listener closed");
        },
      },
    );
    expect(res.proposal).toBeDefined();
    expect(seen.slice(0, 4)).toEqual([
      "start model",
      "step model",
      "start draft_plan",
      "step draft_plan",
    ]);
  });
});

describe("planner: model call timeouts", () => {
  it("gives the model a whole number of milliseconds, the turn's time left", async () => {
    const seen: number[] = [];
    const model: PlannerModel = async ({ timeoutMs }) => {
      seen.push(timeoutMs);
      return message([text("Where to?")]);
    };
    await setup(model, { turnDeadlineMs: 9_999.5 }).planner.turn({ message: "hi" });
    expect(Number.isInteger(seen[0])).toBe(true);
    expect(seen[0]).toBeLessThanOrEqual(9_999);
  });
});

describe("planner: searching on the way", () => {
  /** A planner whose geocoder records how it was asked, and an optional failing router. */
  function onTheWaySetup(model: PlannerModel, routeFails = false) {
    const calls: { query: string; along?: { lat: number; lng: number }[] }[] = [];
    const geocode = vi.fn(
      async (q: string, _near?: unknown, opts?: { along?: { lat: number; lng: number }[] }) => {
        calls.push({ query: q, along: opts?.along });
        return PLACES[q.toLowerCase()] ?? [];
      },
    );
    const route = vi.fn(async (req: RouteRequest) => {
      if (routeFails) throw new RoutingError("upstream", "down");
      return fakeRoute(req);
    });
    const planner = createPlanner({
      model,
      sessions: new SessionStore({ ttlMs: 60_000, maxSessions: 10 }),
      geocode,
      route,
      options: OPTIONS,
    });
    return { planner, calls, route };
  }

  /** Captures the tool results the model was sent after its first batch. */
  function firstBatch(...batch: Block[]) {
    let sent: Msg[] = [];
    const model = scripted(
      () => batch,
      (m) => {
        sent = m;
        return [text("Done.")];
      },
    );
    return { model, results: () => results(sent) };
  }

  it("finds the destination first, routes start to destination, and searches along that route", async () => {
    const { model, results: sent } = firstBatch(
      COFFEE_PLAN(),
      toolUse("search_nearby_places", { slot: "s2", query: "coffee", on_the_way: true }),
      toolUse("geocode_place", { slot: "s3", query: "Avalon Mall" }),
    );
    const { planner, calls, route } = onTheWaySetup(model);
    const res = await planner.turn({ message: "Coffee on the way to Avalon Mall", here: HERE });

    // The geocode ran before the search, though the model listed it second.
    expect(calls.map((c) => c.query)).toEqual(["Avalon Mall", "coffee"]);
    // The route searched along is here → the mall's first match.
    expect(route.mock.calls[0]![0].stops).toEqual([HERE, { lat: 47.5613, lng: -52.7539 }]);
    expect(calls[1]!.along).toEqual([HERE, { lat: 47.5613, lng: -52.7539 }]);
    const search = sent().find((r) => r.body.slot === "s2")!.body;
    expect(search.near).toEqual({
      on_the_way: { from: "here", to: expect.any(String) },
      along: "route",
    });
    expect(search.places[0].untrusted_text.name).toBe("Jumping Bean");
    expect(res.steps.find((s) => s.name === "search_nearby_places")?.detail).toBe(
      "1 place on the way",
    );
  });

  it("asks for the destination first when it hasn't been found", async () => {
    const { model, results: sent } = firstBatch(
      COFFEE_PLAN(),
      toolUse("search_nearby_places", { slot: "s2", query: "coffee", on_the_way: true }),
    );
    const { planner, calls } = onTheWaySetup(model);
    await planner.turn({ message: "Coffee on the way to Avalon Mall", here: HERE });
    const err = sent().find((r) => r.isError)!.body;
    expect(err.error).toBe("plan_mismatch");
    expect(err.message).toMatch(/start and the destination found first/);
    expect(calls).toEqual([]);
  });

  it("searches along the straight line between the ends when routing is down", async () => {
    const { model, results: sent } = firstBatch(
      COFFEE_PLAN(),
      toolUse("geocode_place", { slot: "s3", query: "Avalon Mall" }),
      toolUse("search_nearby_places", { slot: "s2", query: "coffee", on_the_way: true }),
    );
    const { planner, calls } = onTheWaySetup(model, true);
    await planner.turn({ message: "Coffee on the way to Avalon Mall", here: HERE });
    expect(calls[1]!.along).toEqual([
      { lat: HERE.lat, lng: HERE.lng },
      { lat: 47.5613, lng: -52.7539 },
    ]);
    const search = sent().find((r) => r.body.slot === "s2")!.body;
    expect(search.near.along).toMatch(/straight line/);
  });

  it("refuses on_the_way with near_ref, or for the destination itself", async () => {
    const { model, results: sent } = firstBatch(
      COFFEE_PLAN(),
      toolUse("geocode_place", { slot: "s3", query: "Avalon Mall" }),
      toolUse("search_nearby_places", {
        slot: "s2",
        query: "coffee",
        on_the_way: true,
        near_ref: "here",
      }),
      toolUse("search_nearby_places", { slot: "s3", query: "mall", on_the_way: true }),
    );
    await onTheWaySetup(model).planner.turn({ message: "x", here: HERE });
    const errors = sent()
      .filter((r) => r.isError)
      .map((r) => r.body.error);
    expect(errors).toEqual(["invalid_args", "plan_mismatch"]);
  });
});

describe("planner: avoiding tolls and highways", () => {
  const avoidPlan = (avoid: string[], mode = "drive") =>
    toolUse("draft_plan", {
      summary: "Test trip",
      mode,
      slots: [slot("s1", "origin", "here"), slot("s2", "destination", "named", "Signal Hill")],
      ...NO_CONSTRAINTS,
      constraints: { ...NO_CONSTRAINTS.constraints, avoid },
    });
  const hillRefs = (m: Msg[]) => ["here", refOf(m, "Signal Hill")];

  it("routes avoiding them, tells the model about tolls, and puts a check on the card for each", async () => {
    let sent: Msg[] = [];
    const model = scripted(
      () => [
        avoidPlan(["tolls", "highways"]),
        toolUse("geocode_place", { slot: "s2", query: "Signal Hill" }),
      ],
      (m) => [toolUse("compute_route", { stop_refs: hillRefs(m), mode: "drive" })],
      (m) => {
        sent = m;
        return [
          toolUse("save_trip", {
            title: "Hill",
            stop_refs: hillRefs(m),
            mode: "drive",
            note: null,
          }),
        ];
      },
    );
    const { planner, route } = setup(model);
    route.mockImplementation(async (req) => ({ ...fakeRoute(req), tolls: true }));
    const res = await planner.turn({ message: "Signal Hill, no tolls or highways", here: HERE });

    expect(route).toHaveBeenCalledTimes(1); // save_trip reused the cached route
    expect(route.mock.calls[0]![0].avoid).toEqual(["tolls", "highways"]);
    const computed = results(sent).find((r) => r.body.stop_refs)!.body;
    expect(computed).toMatchObject({ avoiding: ["tolls", "highways"], has_tolls: true });
    expect(res.proposal?.avoid).toEqual(["tolls", "highways"]);
    expect(res.proposal?.avoidChecks).toEqual([
      expect.objectContaining({ label: "Avoid tolls", status: "missed", strength: "prefer" }),
      expect.objectContaining({ label: "Avoid highways", status: "unknown" }),
    ]);
  });

  it("marks tolls met when the route has none, and sends no avoid when none was asked", async () => {
    const run = async (avoid: string[]) => {
      const model = scripted(
        () => [avoidPlan(avoid), toolUse("geocode_place", { slot: "s2", query: "Signal Hill" })],
        (m) => [
          toolUse("save_trip", {
            title: "Hill",
            stop_refs: hillRefs(m),
            mode: "drive",
            note: null,
          }),
        ],
      );
      const { planner, route } = setup(model);
      route.mockImplementation(async (req) => ({
        ...fakeRoute(req),
        ...(req.avoid?.includes("tolls") && { tolls: false }),
      }));
      const res = await planner.turn({ message: "Signal Hill", here: HERE });
      return { res, req: route.mock.calls[0]![0] };
    };
    const tolls = await run(["tolls"]);
    expect(tolls.res.proposal?.avoidChecks).toEqual([
      expect.objectContaining({ label: "Avoid tolls", status: "met" }),
    ]);
    const none = await run([]);
    expect(none.req).not.toHaveProperty("avoid");
    expect(none.res.proposal?.avoidChecks).toEqual([]);
  });

  it("refuses avoid for a walk, and re-routes when a revised plan drops it", async () => {
    let first: Msg[] = [];
    const model = scripted(
      () => [avoidPlan(["highways"], "walk")],
      (m) => {
        first = m;
        return [
          avoidPlan(["highways"]),
          toolUse("geocode_place", { slot: "s2", query: "Signal Hill" }),
        ];
      },
      (m) => [toolUse("compute_route", { stop_refs: hillRefs(m), mode: "drive" })],
      () => [avoidPlan([])],
      (m) => [toolUse("compute_route", { stop_refs: hillRefs(m), mode: "drive" })],
      () => [text("Done.")],
    );
    const { planner, route } = setup(model);
    await planner.turn({ message: "Walk to Signal Hill, no highways", here: HERE });

    const refused = results(first)[0]!;
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.body)).toMatch(/driving only/);
    // Same stops, different avoids: two routes, not one from the cache.
    expect(route.mock.calls.map((c) => c[0].avoid)).toEqual([["highways"], undefined]);
  });
});

describe("planner: fuel and EV plugs", () => {
  const fuelPlan = (fuelType: object | null, kind = "fuel") =>
    toolUse("draft_plan", {
      summary: "Test trip",
      mode: "drive",
      slots: [
        slot("s1", "origin", "here"),
        slot("s2", "stop", "category", "gas station", kind),
        slot("s3", "destination", "named", "Signal Hill"),
      ],
      ...NO_CONSTRAINTS,
      constraints: { ...NO_CONSTRAINTS.constraints, fuel_type: fuelType },
    });

  /** The options each search was sent with, by query. */
  async function searches(plan: ReturnType<typeof toolUse>) {
    const seen: [string, unknown][] = [];
    const geocode = vi.fn(async (q: string, _near?: unknown, opts?: unknown) => {
      seen.push([q, opts]);
      return PLACES[q.toLowerCase()] ?? [];
    });
    let sent: Msg[] = [];
    const planner = createPlanner({
      model: scripted(
        () => [
          plan,
          toolUse("search_nearby_places", { slot: "s2", query: "gas station", on_the_way: false }),
          toolUse("geocode_place", { slot: "s3", query: "Signal Hill" }),
        ],
        (m) => {
          sent = m;
          return [text("Done.")];
        },
      ),
      sessions: new SessionStore({ ttlMs: 60_000, maxSessions: 10 }),
      geocode,
      route: async (req) => fakeRoute(req),
      options: OPTIONS,
    });
    await planner.turn({ message: "Diesel on the way to Signal Hill", here: HERE });
    return { seen, sent };
  }

  it("asks the place search for fuel types only when the plan names a fuel", async () => {
    const withFuel = await searches(fuelPlan({ type: "diesel", strength: "must" }));
    expect(withFuel.seen).toEqual([
      ["gas station", { extras: ["fuel"] }],
      ["Signal Hill", undefined],
    ]);
    const without = await searches(fuelPlan(null));
    expect(without.seen.map(([, o]) => o)).toEqual([undefined, undefined]);
  });

  it("refuses a fuel type without a fuel stop", async () => {
    const { sent } = await searches(fuelPlan({ type: "diesel", strength: "must" }, "coffee"));
    const refused = results(sent)[0]!;
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.body)).toMatch(/needs a stop of kind \\"fuel\\"/);
  });

  it("a place found again by a search that asked for more keeps the new facts", () => {
    const registry = new PlaceRegistry();
    const station = { id: "G9", name: "Gas Bar", address: "", lat: 1, lng: 2 };
    const first = registry.add(station);
    expect(first.fuelTypes).toBeUndefined();
    const again = registry.add({ ...station, fuelTypes: ["diesel"] });
    expect(again.ref).toBe(first.ref);
    expect(registry.get(first.ref)?.fuelTypes).toEqual(["diesel"]);
  });
});

describe("planner: reusing routes", () => {
  /** Two turns that each route here → Signal Hill, the second from `then`. */
  async function twice(then: { lat: number; lng: number }, over: Partial<PlannerOptions> = {}) {
    const routeIt: Step = (m) => [
      toolUse("compute_route", { stop_refs: ["here", refOf(m, "Signal Hill")], mode: "drive" }),
    ];
    const { planner, route } = setup(
      scripted(
        () => [HILL_PLAN(), toolUse("geocode_place", { slot: "s2", query: "Signal Hill" })],
        routeIt,
        () => [text("There you go.")],
        routeIt,
        () => [text("Checked again.")],
      ),
      over,
    );
    const first = await planner.turn({ message: "Signal Hill", here: HERE });
    const second = await planner.turn({
      message: "And now?",
      here: then,
      sessionId: first.sessionId,
    });
    expect([first.source, second.source]).toEqual(["ai", "ai"]);
    return route.mock.calls.map(([req]) => req.stops[0]);
  }

  it("asks again from the new position once the traveller has moved", async () => {
    const moved = { lat: HERE.lat + 0.1, lng: HERE.lng };
    expect(await twice(moved)).toEqual([HERE, moved]);
  });

  it("keeps the route through GPS jitter", async () => {
    expect(await twice({ lat: HERE.lat + 0.0001, lng: HERE.lng })).toEqual([HERE]);
  });

  it("asks again when the route is too old", async () => {
    expect(await twice(HERE, { routeMaxAgeMs: 0 })).toEqual([HERE, HERE]);
  });
});

describe("planner: other routes, and confirming the one chosen", () => {
  /** SYNTHETIC: a router that, asked for alternatives, offers one slower route. */
  const withOneAlternative = vi.fn(async (req: RouteRequest): Promise<Route> => {
    const main = fakeRoute(req);
    if (!req.alternatives) return main;
    const slower = { ...main, durationSeconds: main.durationSeconds + 120, path: [...req.stops] };
    return {
      ...main,
      label: "Fastest · 10 min",
      why: ["Fastest of the 2 routes: 2 min sooner than the next."],
      alternatives: [
        {
          label: "+2 min · other roads",
          details: ["2 min slower than the recommended route (12 min against 10 min)."],
          via: [{ leg: 0, lat: 47.566, lng: -52.73 }],
          route: slower,
        },
      ],
    };
  });

  function setupAlt() {
    const saveTrip = vi.fn<TripSaver>(async () => "trip-1");
    const planner = createPlanner({
      model: scripted(...PLAN_STEPS),
      sessions: new SessionStore({ ttlMs: 60_000, maxSessions: 10 }),
      geocode: fakeGeocode,
      route: withOneAlternative,
      saveTrip,
      trace: async () => {},
      options: OPTIONS,
    });
    return { planner, saveTrip };
  }

  it("proposes the other routes with their own numbers and checks, and why the first", async () => {
    const { planner } = setupAlt();
    const res = await planner.turn({ message: "Coffee then Avalon Mall", here: HERE });
    const p = res.proposal!;
    expect(p.route.label).toBe("Fastest · 10 min");
    expect(p.route.why).toEqual(["Fastest of the 2 routes: 2 min sooner than the next."]);
    expect(p.alternatives).toHaveLength(1);
    expect(p.alternatives![0]).toMatchObject({
      label: "+2 min · other roads",
      route: { durationSeconds: 720 },
      avoidChecks: [],
    });
  });

  it("saves the route chosen, with its via points, and drops the others", async () => {
    const { planner, saveTrip } = setupAlt();
    const res = await planner.turn({ message: "Coffee then Avalon Mall", here: HERE });
    const done = await planner.confirm(res.proposal!.id, res.sessionId, USER, undefined, 1);
    const saved = saveTrip.mock.calls[0]![1];
    expect(saved.route).toMatchObject({
      durationSeconds: 720,
      label: "+2 min · other roads",
      via: [{ leg: 0, lat: 47.566, lng: -52.73 }],
    });
    expect(saved.alternatives).toBeUndefined();
    expect(done.proposal.route.durationSeconds).toBe(720);
    expect(done.proposal.status).toBe("confirmed");
  });

  it("refuses a route that wasn't offered, and saves nothing", async () => {
    const { planner, saveTrip } = setupAlt();
    const res = await planner.turn({ message: "Coffee then Avalon Mall", here: HERE });
    await expect(
      planner.confirm(res.proposal!.id, res.sessionId, USER, undefined, 2),
    ).rejects.toMatchObject({
      kind: "not_found",
    });
    expect(saveTrip).not.toHaveBeenCalled();
    // The proposal is still there to confirm with a route that exists.
    await planner.confirm(res.proposal!.id, res.sessionId, USER);
    expect(saveTrip.mock.calls[0]![1].route.durationSeconds).toBe(600);
  });
});
