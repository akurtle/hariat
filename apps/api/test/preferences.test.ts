import Anthropic from "@anthropic-ai/sdk";
import type {
  Place,
  PlanView,
  PreferenceKey,
  PreferenceSetting,
  Route,
  RouteRequest,
} from "@hariat/shared";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import type { PlannerModel } from "../src/planner/model";
import { preferencesContext, preferenceUses } from "../src/planner/preferences";
import { createPlanner } from "../src/planner/service";
import { SessionStore } from "../src/planner/session";
import { createMemoryPreferenceStore, type PreferenceStore } from "../src/preferences/store";

// SYNTHETIC: hand-written preferences, plans, places and routes.

const appWith = (store: PreferenceStore) =>
  createApp({
    demoUser: async () => ({ id: "user-1", email: "demo@hariat.local", demo: true }),
    preferences: () => store,
  });

describe("preferences API", () => {
  it("starts empty, saves a setting, and lists it", async () => {
    const app = appWith(createMemoryPreferenceStore());
    expect((await request(app).get("/api/preferences")).body).toEqual({ preferences: [] });

    const put = await request(app).put("/api/preferences/fuel_type").send({ value: "diesel" });
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({ key: "fuel_type", value: "diesel" });
    expect(put.body.updatedAt).toEqual(expect.any(String));

    await request(app).put("/api/preferences/avoid_tolls").send({ value: true });
    const list = await request(app).get("/api/preferences");
    // In the fixed key order, not the order they were set.
    expect(list.body.preferences.map((p: { key: string }) => p.key)).toEqual([
      "avoid_tolls",
      "fuel_type",
    ]);
  });

  it("replaces a setting rather than adding a second one", async () => {
    const app = appWith(createMemoryPreferenceStore());
    await request(app).put("/api/preferences/travel_mode").send({ value: "drive" });
    await request(app).put("/api/preferences/travel_mode").send({ value: "walk" });
    const list = await request(app).get("/api/preferences");
    expect(list.body.preferences).toHaveLength(1);
    expect(list.body.preferences[0].value).toBe("walk");
  });

  it("accepts only the fixed keys and each key's own values", async () => {
    const app = appWith(createMemoryPreferenceStore());
    const unknown = await request(app).put("/api/preferences/home_address").send({ value: "x" });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error).toMatch(/Unknown preference/);
    for (const [key, value] of [
      ["fuel_type", "rocket fuel"],
      ["avoid_tolls", false],
      ["objective", "scenic"],
      ["wheelchair_parking", "ignore"],
      ["travel_mode", { mode: "drive" }],
    ] as const) {
      const res = await request(app).put(`/api/preferences/${key}`).send({ value });
      expect(res.status, `${key}=${JSON.stringify(value)}`).toBe(400);
    }
    // Free text can't ride along in the body either.
    const extra = await request(app)
      .put("/api/preferences/fuel_type")
      .send({ value: "diesel", note: "I live at 12 Main St" });
    expect(extra.status).toBe(400);
  });

  it("deletes one setting, and says so when it wasn't set", async () => {
    const app = appWith(createMemoryPreferenceStore([{ key: "avoid_highways", value: true }]));
    expect((await request(app).delete("/api/preferences/avoid_highways")).status).toBe(204);
    expect((await request(app).delete("/api/preferences/avoid_highways")).status).toBe(404);
    expect((await request(app).delete("/api/preferences/nope")).status).toBe(400);
  });

  it("deletes them all", async () => {
    const app = appWith(
      createMemoryPreferenceStore([
        { key: "avoid_tolls", value: true },
        { key: "objective", value: "lowest_fuel" },
      ]),
    );
    expect((await request(app).delete("/api/preferences")).body).toEqual({ deleted: 2 });
    expect((await request(app).get("/api/preferences")).body.preferences).toEqual([]);
  });

  it("answers 503 when there's no store, or the database is down", async () => {
    expect((await request(createApp()).get("/api/preferences")).status).toBe(503);
    const broken: PreferenceStore = {
      list: () => Promise.reject(new Error("connection refused")),
      set: () => Promise.reject(new Error("connection refused")),
      remove: () => Promise.reject(new Error("connection refused")),
      used: () => Promise.reject(new Error("connection refused")),
      clear: () => Promise.reject(new Error("connection refused")),
    };
    const res = await request(appWith(broken)).get("/api/preferences");
    expect(res.status).toBe(503);
    expect(res.body.error).not.toMatch(/connection refused/);
  });
});

// ---------------------------------------------------------------------------

type Kind = PlanView["slots"][number]["kind"];

const plan = (over: Partial<PlanView> = {}, kinds: Kind[] = []): PlanView => ({
  version: 1,
  summary: "Test",
  mode: "drive",
  order: "fixed",
  objective: "fastest",
  constraints: {
    arrive_by: null,
    max_detour_minutes: null,
    open_on_arrival: "ignore",
    avoid: [],
    wheelchair_parking: "ignore",
    fuel_type: null,
    ev_connector: null,
    budget: null,
  },
  slots: [
    {
      slot: "s1",
      role: "origin",
      source: "here",
      query: null,
      kind: null,
      required: true,
      visit_minutes: null,
      status: "found",
    },
    ...kinds.map((kind, i) => ({
      slot: `k${i}`,
      role: "stop" as const,
      source: "category" as const,
      query: String(kind),
      kind,
      required: true,
      visit_minutes: null,
      status: "found" as const,
    })),
  ],
  ...over,
});

describe("preferences in the planner", () => {
  it("tells the model each saved setting in its plan's own terms", () => {
    expect(preferencesContext([])).toBeNull();
    const line = preferencesContext([
      { key: "avoid_tolls", value: true },
      { key: "fuel_type", value: "diesel" },
      { key: "objective", value: "lowest_fuel" },
    ]);
    expect(line).toBe(
      "The traveller's saved preferences: avoid tolls (driving); fuel_type diesel, must (with a fuel stop); objective lowest_fuel.",
    );
  });

  it("shows only the preferences that apply to this trip", () => {
    const prefs: PreferenceSetting[] = [
      { key: "avoid_tolls", value: true },
      { key: "fuel_type", value: "diesel" },
      { key: "ev_connector", value: "ccs1" },
      { key: "objective", value: "lowest_fuel" },
    ];
    // A walk: tolls and lowest fuel don't apply; there's no fuel or charging stop.
    expect(preferenceUses(prefs, plan({ mode: "walk" }))).toEqual([]);
    // A drive with a fuel stop: tolls, fuel and the objective apply; the plug doesn't.
    expect(preferenceUses(prefs, plan({}, ["fuel"])).map((u) => u.key)).toEqual([
      "avoid_tolls",
      "fuel_type",
      "objective",
    ]);
  });

  it("marks each one used when the plan follows it, and not used when it doesn't", () => {
    const prefs: PreferenceSetting[] = [
      { key: "travel_mode", value: "drive" },
      { key: "avoid_tolls", value: true },
      { key: "avoid_highways", value: true },
      { key: "wheelchair_parking", value: "prefer" },
      { key: "fuel_type", value: "diesel" },
    ];
    const followed = plan(
      {
        constraints: {
          ...plan().constraints,
          avoid: ["tolls", "highways"],
          // Stronger than saved still counts.
          wheelchair_parking: "must",
          fuel_type: { type: "diesel", strength: "must" },
        },
      },
      ["fuel"],
    );
    expect(preferenceUses(prefs, followed).every((u) => u.used)).toBe(true);

    // "Take the highway this time", and regular gas.
    const overridden = plan(
      {
        constraints: {
          ...plan().constraints,
          avoid: ["tolls"],
          fuel_type: { type: "regular", strength: "must" },
        },
      },
      ["fuel"],
    );
    expect(preferenceUses(prefs, overridden).map((u) => [u.label, u.used])).toEqual([
      ["Drive by default", true],
      ["Avoid tolls", true],
      ["Avoid highways", false],
      ["Wheelchair-accessible parking (prefer)", false],
      ["Fuel: diesel", false],
    ]);
  });
});

// ---------------------------------------------------------------------------
// A planner turn with saved preferences.
// ---------------------------------------------------------------------------

type Msg = Anthropic.Beta.BetaMessageParam;
type Block = Anthropic.Beta.BetaContentBlock;

const HILL: Place = {
  id: "R4",
  name: "Signal Hill",
  address: "St. John's",
  lat: 47.5701,
  lng: -52.6819,
};

const route = (req: RouteRequest): Route => ({
  provider: "google",
  mode: req.mode,
  trafficAware: true,
  distanceMeters: 3000,
  durationSeconds: 420,
  legs: [{ distanceMeters: 3000, durationSeconds: 420 }],
  path: req.stops,
  warnings: [],
});

let n = 0;
const toolUse = (name: string, input: unknown) =>
  ({ type: "tool_use", id: `tu_${++n}`, name, input }) as Block;
const reply = (content: Block[]) =>
  ({
    id: `msg_${++n}`,
    type: "message",
    role: "assistant",
    model: "scripted",
    content,
    stop_reason: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  }) as unknown as Anthropic.Beta.BetaMessage;

/** Drafts here → Signal Hill by car, avoiding what it's told, and stops there or proposes it. */
function drafting(avoid: string[], propose = false) {
  const sent: Msg[][] = [];
  const model: PlannerModel = async ({ messages }) => {
    sent.push(structuredClone(messages));
    if (propose && sent.length === 2)
      return reply([toolUse("geocode_place", { slot: "s2", query: "Signal Hill" })]);
    if (propose && sent.length === 3)
      return reply([
        toolUse("save_trip", {
          title: "Signal Hill",
          stop_refs: ["here", "p1"],
          mode: "drive",
          note: null,
        }),
      ]);
    if (sent.length > 1)
      return reply([{ type: "text", text: "Where to next?", citations: null } as Block]);
    return reply([
      toolUse("draft_plan", {
        summary: "To Signal Hill",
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
          avoid,
        },
        objective: "fastest",
      }),
    ]);
  };
  return { model, sent };
}

function plannerWith(
  model: PlannerModel,
  loadPreferences?: () => Promise<PreferenceSetting[]>,
  preferencesUsed?: (userId: string, keys: PreferenceKey[]) => Promise<void>,
) {
  return createPlanner({
    model,
    ...(loadPreferences && { loadPreferences }),
    ...(preferencesUsed && { preferencesUsed }),
    sessions: new SessionStore({ ttlMs: 60_000, maxSessions: 10 }),
    geocode: vi.fn(async () => [HILL]),
    route: vi.fn(async (req: RouteRequest) => route(req)),
    options: {
      maxSteps: 8,
      modelTimeoutMs: 10_000,
      turnDeadlineMs: 30_000,
      toolAttempts: 1,
      toolRetryDelayMs: 0,
      proposalTtlMs: 60_000,
      faults: {},
      maxSearches: 3,
      maxWaitMinutes: 30,
      maxCandidates: 4,
      minModelCallMs: 1_000,
      routeMaxAgeMs: 5 * 60_000,
      minMoveM: 50,
    },
  });
}

const firstMessage = (sent: Msg[][]) => String(sent[0]![0]!.content);
const HERE = { lat: 47.5615, lng: -52.7126 };

describe("planner turn with saved preferences", () => {
  it("sends them with the message and reports the plan using them", async () => {
    const store = createMemoryPreferenceStore([{ key: "avoid_tolls", value: true }]);
    const { model, sent } = drafting(["tolls"]);
    const res = await plannerWith(model, () => store.list()).turn({
      message: "Take me to Signal Hill",
      here: HERE,
    });
    expect(firstMessage(sent)).toContain(
      "The traveller's saved preferences: avoid tolls (driving).",
    );
    expect(res.preferences).toEqual([{ key: "avoid_tolls", label: "Avoid tolls", used: true }]);
  });

  it("shows a preference the plan didn't follow as not used", async () => {
    const store = createMemoryPreferenceStore([{ key: "avoid_tolls", value: true }]);
    const res = await plannerWith(drafting([]).model, () => store.list()).turn({
      message: "Take me to Signal Hill, tolls are fine today",
      here: HERE,
    });
    expect(res.preferences).toEqual([{ key: "avoid_tolls", label: "Avoid tolls", used: false }]);
  });

  it("stops using one as soon as it's deleted", async () => {
    const store = createMemoryPreferenceStore([{ key: "avoid_tolls", value: true }]);
    await store.remove("avoid_tolls");
    const { model, sent } = drafting([]);
    const res = await plannerWith(model, () => store.list()).turn({
      message: "Take me to Signal Hill",
      here: HERE,
    });
    expect(firstMessage(sent)).not.toContain("saved preferences");
    expect(res.preferences).toBeUndefined();
  });

  /** Offers it, then ends with a line of text. */
  const offering = (preference: string): PlannerModel => {
    let calls = 0;
    return async () =>
      calls++ === 0
        ? reply([toolUse("offer_preference", { preference })])
        : reply([{ type: "text", text: "Press Save to keep that.", citations: null } as Block]);
  };

  it("offers a rule the traveller stated, and saves nothing itself", async () => {
    const store = createMemoryPreferenceStore();
    const res = await plannerWith(offering("fuel_type:diesel"), () => store.list()).turn({
      message: "My car takes diesel, remember that",
    });
    expect(res.offeredPreferences).toEqual([{ key: "fuel_type", value: "diesel" }]);
    expect(await store.list()).toEqual([]);
  });

  it("doesn't offer one that's saved already, or a setting that doesn't exist", async () => {
    const store = createMemoryPreferenceStore([{ key: "avoid_tolls", value: true }]);
    for (const p of ["avoid_tolls:true", "home:here", "fuel_type:true"]) {
      const res = await plannerWith(offering(p), () => store.list()).turn({ message: "Always" });
      expect(res.offeredPreferences).toBeUndefined();
    }
  });

  it("notes which saved ones a signed-in traveller's proposed trip used", async () => {
    const preferencesUsed = vi.fn(async () => {});
    const saved = async (): Promise<PreferenceSetting[]> => [
      { key: "avoid_tolls", value: true },
      { key: "avoid_highways", value: true },
    ];
    const planner = plannerWith(drafting(["tolls"], true).model, saved, preferencesUsed);
    const res = await planner.turn({ message: "Signal Hill", here: HERE }, { userId: "u1" });
    expect(res.proposal).toBeDefined();
    expect(preferencesUsed).toHaveBeenCalledExactlyOnceWith("u1", ["avoid_tolls"]);
  });

  it("plans without them when they can't be read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { model, sent } = drafting([]);
    const res = await plannerWith(model, () => Promise.reject(new Error("db down"))).turn({
      message: "Take me to Signal Hill",
      here: HERE,
    });
    expect(res.source).toBe("ai");
    expect(firstMessage(sent)).not.toContain("saved preferences");
    expect(warn).toHaveBeenCalledWith("saved preferences unavailable (Error)");
    warn.mockRestore();
  });
});
