import type Anthropic from "@anthropic-ai/sdk";
import { TripDraft, type Place, type Route, type RouteRequest } from "@hariat/shared";
import { describe, expect, it, vi } from "vitest";
import { isModelTimeout } from "../src/planner/model";
import {
  createOllamaModel,
  OllamaError,
  BAD_TOOL_CALL_NOTE,
  toOllamaMessages,
  toOllamaTools,
  warmUpOllama,
  type OllamaMessage,
  type OllamaModelOptions,
} from "../src/planner/ollama";
import { createPlanner } from "../src/planner/service";
import { SessionStore } from "../src/planner/session";
import { TOOL_DEFINITIONS } from "../src/planner/tools";

// SYNTHETIC: a fake Ollama server; no real model is called.

type Msg = Anthropic.Beta.BetaMessageParam;

interface OllamaRequest {
  model: string;
  messages: OllamaMessage[];
  tools?: { type: string; function: { name: string; parameters: unknown } }[];
  stream?: boolean;
  keep_alive?: string;
  think?: boolean;
  options?: { num_predict?: number };
}

/** A fake fetch that records each request body and answers with the next reply. */
function fakeOllama(...replies: ((req: OllamaRequest) => unknown)[]) {
  const requests: OllamaRequest[] = [];
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const req = JSON.parse(String(init?.body)) as OllamaRequest;
    requests.push(req);
    const reply = replies[requests.length - 1];
    if (!reply) throw new Error("fake Ollama ran out of replies");
    const out = reply(req);
    return out instanceof Response ? out : Response.json(out);
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, requests, calls: fetch };
}

const chat = (
  content: string,
  toolCalls: { name: string; arguments: unknown }[] = [],
  doneReason = "stop",
) => ({
  model: "qwen3:8b",
  message: {
    role: "assistant",
    content,
    ...(toolCalls.length && {
      tool_calls: toolCalls.map((c) => ({ function: { name: c.name, arguments: c.arguments } })),
    }),
  },
  done: true,
  done_reason: doneReason,
  prompt_eval_count: 1200,
  eval_count: 80,
});

const OPTS: OllamaModelOptions = {
  baseUrl: "http://localhost:11434",
  model: "qwen3:8b",
  maxTokens: 4000,
  keepAlive: "30m",
  numCtx: 16384,
};

const call = (model: ReturnType<typeof createOllamaModel>, messages: Msg[], timeoutMs = 5000) =>
  model({ system: "SYSTEM", tools: TOOL_DEFINITIONS, messages, timeoutMs });

describe("Ollama adapter: the request", () => {
  it("turns the planner's conversation into Ollama chat messages", () => {
    const messages: Msg[] = [
      { role: "user", content: "Take me to Signal Hill" },
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "", signature: "sig" },
          { type: "text", text: "Looking it up." },
          { type: "tool_use", id: "tu_1", name: "geocode_place", input: { slot: "s2" } },
          { type: "tool_use", id: "tu_2", name: "draft_plan", input: { mode: "drive" } },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "tu_1", content: '{"matches":[]}' },
          { type: "tool_result", tool_use_id: "tu_2", content: '{"error":"x"}', is_error: true },
        ],
      },
    ];
    expect(toOllamaMessages("SYSTEM", messages)).toEqual([
      { role: "system", content: "SYSTEM" },
      { role: "user", content: "Take me to Signal Hill" },
      {
        role: "assistant",
        content: "Looking it up.",
        tool_calls: [
          { function: { name: "geocode_place", arguments: { slot: "s2" } } },
          { function: { name: "draft_plan", arguments: { mode: "drive" } } },
        ],
      },
      { role: "tool", content: '{"matches":[]}', tool_name: "geocode_place" },
      { role: "tool", content: 'Error: {"error":"x"}', tool_name: "draft_plan" },
    ]);
  });

  it("offers the same tools, names and schemas, without the strict flag", () => {
    const tools = toOllamaTools(TOOL_DEFINITIONS);
    expect(tools.map((t) => t.function.name)).toEqual(TOOL_DEFINITIONS.map((t) => t.name));
    expect(tools[0]!.function.parameters).toEqual(TOOL_DEFINITIONS[0]!.input_schema);
    expect(JSON.stringify(tools)).not.toContain('"strict"');
  });

  it("sends the model, no streaming, keep_alive, the token cap and context; think only when set", async () => {
    const plain = fakeOllama(() => chat("Hi"));
    await call(createOllamaModel({ ...OPTS, fetch: plain.fetch }), [
      { role: "user", content: "Hi" },
    ]);
    expect(plain.requests[0]).toMatchObject({
      model: "qwen3:8b",
      stream: false,
      keep_alive: "30m",
      options: { num_predict: 4000, num_ctx: 16384 },
    });
    expect(plain.requests[0]).not.toHaveProperty("think");
    expect(String(plain.calls.mock.calls[0]![0])).toBe("http://localhost:11434/api/chat");

    const off = fakeOllama(() => chat("Hi"));
    await call(createOllamaModel({ ...OPTS, think: false, fetch: off.fetch }), [
      { role: "user", content: "Hi" },
    ]);
    expect(off.requests[0]!.think).toBe(false);
  });
});

describe("Ollama adapter: the reply", () => {
  it("turns tool calls into tool_use blocks with unique ids", async () => {
    const o = fakeOllama(() =>
      chat("", [
        { name: "geocode_place", arguments: { slot: "s2", query: "Signal Hill" } },
        // Some models send the arguments as a JSON string.
        { name: "draft_plan", arguments: '{"mode":"drive"}' },
      ]),
    );
    const res = await call(createOllamaModel({ ...OPTS, fetch: o.fetch }), [
      { role: "user", content: "Hi" },
    ]);
    expect(res.stop_reason).toBe("tool_use");
    const uses = res.content.filter((b) => b.type === "tool_use");
    expect(uses.map((b) => [b.name, b.input])).toEqual([
      ["geocode_place", { slot: "s2", query: "Signal Hill" }],
      ["draft_plan", { mode: "drive" }],
    ]);
    expect(new Set(uses.map((b) => b.id)).size).toBe(2);
    expect(res.usage).toMatchObject({
      input_tokens: 1200,
      output_tokens: 80,
      cache_read_input_tokens: 0,
    });
    expect(res.model).toBe("qwen3:8b");
  });

  it("ends the turn on text alone, and reports a cut-off reply as max_tokens", async () => {
    const o = fakeOllama(
      () => chat("Where would you like to go?"),
      () => chat("Partial", [], "length"),
    );
    const model = createOllamaModel({ ...OPTS, fetch: o.fetch });
    const done = await call(model, [{ role: "user", content: "Hi" }]);
    expect(done.stop_reason).toBe("end_turn");
    expect(done.content).toEqual([
      { type: "text", text: "Where would you like to go?", citations: null },
    ]);
    expect((await call(model, [{ role: "user", content: "Hi" }])).stop_reason).toBe("max_tokens");
  });
});

describe("Ollama adapter: failures", () => {
  it("reports Ollama's error status, such as a model that isn't pulled", async () => {
    const o = fakeOllama(() =>
      Response.json({ error: "model 'qwen3:8b' not found" }, { status: 404 }),
    );
    const err = await call(createOllamaModel({ ...OPTS, fetch: o.fetch }), [
      { role: "user", content: "Hi" },
    ]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OllamaError);
    expect(err).toMatchObject({ code: "http", status: 404 });
    expect((err as Error).message).toMatch(/not found/);
    expect(isModelTimeout(err)).toBe(false);
  });

  it("reports an Ollama that isn't running as unreachable", async () => {
    const fetch = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof globalThis.fetch;
    const err = await call(createOllamaModel({ ...OPTS, fetch }), [
      { role: "user", content: "Hi" },
    ]).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "unreachable" });
  });

  it("times out like the Claude client, so the planner falls back for the same reason", async () => {
    // Never answers; gives up only when the request is aborted.
    const fetch = ((_url: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })) as unknown as typeof globalThis.fetch;
    const err = await call(
      createOllamaModel({ ...OPTS, fetch }),
      [{ role: "user", content: "Hi" }],
      20,
    ).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "timeout" });
    expect(isModelTimeout(err)).toBe(true);
  });

  it("rejects a reply with no message", async () => {
    const o = fakeOllama(() => ({ done: true }));
    const err = await call(createOllamaModel({ ...OPTS, fetch: o.fetch }), [
      { role: "user", content: "Hi" },
    ]).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "bad_reply" });
  });
});

const unreadable = () =>
  Response.json(
    { error: "expected element type <function> but have <parameter>" },
    { status: 500 },
  );

describe("Ollama adapter: an unreadable tool call", () => {
  it("is told apart from other server errors", async () => {
    const o = fakeOllama(unreadable, () =>
      Response.json({ error: "out of memory" }, { status: 500 }),
    );
    const model = createOllamaModel({ ...OPTS, fetch: o.fetch });
    const fail = () => call(model, [{ role: "user", content: "Hi" }]).catch((e: unknown) => e);
    expect(await fail()).toMatchObject({ code: "bad_tool_call", status: 500 });
    expect(await fail()).toMatchObject({ code: "http", status: 500 });
  });
});

describe("Ollama adapter: warm-up", () => {
  it("loads the model with an empty chat, at the turns' context size", async () => {
    const o = fakeOllama(() => ({ model: "qwen3:8b", done: true, done_reason: "load" }));
    await warmUpOllama({ ...OPTS, fetch: o.fetch }, 1_000);
    expect(o.requests[0]).toEqual({
      model: "qwen3:8b",
      messages: [],
      keep_alive: "30m",
      options: { num_ctx: 16384 },
    });
  });
});

// ---------------------------------------------------------------------------
// A whole planner turn on the adapter: the loop, plan checks and proposal are unchanged.
// ---------------------------------------------------------------------------

const HILL: Place = {
  id: "R4",
  name: "Signal Hill",
  address: "St. John's",
  lat: 47.5701,
  lng: -52.6819,
};

function fakeRoute(req: RouteRequest): Route {
  const legs = req.stops.slice(1).map(() => ({ distanceMeters: 3000, durationSeconds: 420 }));
  return {
    provider: "google",
    mode: req.mode,
    trafficAware: true,
    distanceMeters: 3000 * legs.length,
    durationSeconds: 420 * legs.length,
    legs,
    path: req.stops,
    warnings: [],
  };
}

/** The ref the planner gave Signal Hill, read from the tool results Ollama was sent. */
function hillRef(req: OllamaRequest): string {
  for (const m of req.messages) {
    if (m.role !== "tool") continue;
    const body = JSON.parse(m.content) as {
      matches?: { untrusted_text: { name: string }; ref: string }[];
    };
    const hit = body.matches?.find((p) => p.untrusted_text.name === "Signal Hill");
    if (hit) return hit.ref;
  }
  throw new Error("no ref for Signal Hill");
}

const slot = (id: string, role: string, source: string, query: string | null = null) => ({
  slot: id,
  role,
  source,
  query,
  kind: null,
  required: true,
  visit_minutes: null,
});

describe("planner on Ollama", () => {
  it("plans a trip end to end and names the model that planned it", async () => {
    const o = fakeOllama(
      () =>
        chat("", [
          {
            name: "draft_plan",
            arguments: {
              summary: "To Signal Hill",
              mode: "drive",
              slots: [
                slot("s1", "origin", "here"),
                slot("s2", "destination", "named", "Signal Hill"),
              ],
              order: "fixed",
              order_rules: [],
              constraints: { arrive_by: null, max_detour_minutes: null, open_on_arrival: "ignore" },
              objective: "fastest",
            },
          },
          { name: "geocode_place", arguments: { slot: "s2", query: "Signal Hill" } },
        ]),
      (req) =>
        chat("", [
          {
            name: "compute_route",
            arguments: { stop_refs: ["here", hillRef(req)], mode: "drive" },
          },
        ]),
      (req) =>
        chat("Here's your drive to Signal Hill.", [
          {
            name: "save_trip",
            arguments: {
              title: "To Signal Hill",
              stop_refs: ["here", hillRef(req)],
              mode: "drive",
            },
          },
        ]),
    );
    const planner = createPlanner({
      model: createOllamaModel({ ...OPTS, fetch: o.fetch }),
      plannedBy: "Ollama (qwen3:8b)",
      sessions: new SessionStore({ ttlMs: 60_000, maxSessions: 10 }),
      geocode: vi.fn(async (q: string) => (q.toLowerCase() === "signal hill" ? [HILL] : [])),
      route: vi.fn(async (req: RouteRequest) => fakeRoute(req)),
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

    const res = await planner.turn({
      message: "Take me to Signal Hill",
      here: { lat: 47.5615, lng: -52.7126 },
    });

    expect(res.source).toBe("ai");
    expect(res.plannedBy).toBe("Ollama (qwen3:8b)");
    expect(res.proposal?.stops.map((s) => s.name)).toEqual(["Your location", "Signal Hill"]);
    expect(res.proposal?.route.durationSeconds).toBe(420);
    // Each tool result went back as a tool message, and no coordinates reached the model.
    const last = o.requests.at(-1)!;
    expect(last.messages.filter((m) => m.role === "tool").map((m) => m.tool_name)).toEqual([
      "draft_plan",
      "geocode_place",
      "compute_route",
    ]);
    expect(JSON.stringify(last.messages)).not.toContain("47.57");
  });
});

describe("a plan from a model without strict tools", () => {
  const draft = {
    summary: "Drive to Signal Hill",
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
    constraints: { arrive_by: null, max_detour_minutes: null, open_on_arrival: "ignore" },
    objective: "fastest",
  };

  it("reads a left-out order_rules as none, while the tool schema still requires it", () => {
    const parsed = TripDraft.safeParse(draft);
    expect(parsed.success).toBe(true);
    expect(parsed.data?.order_rules).toEqual([]);
    const schema = TOOL_DEFINITIONS.find((t) => t.name === "draft_plan")?.input_schema;
    expect(schema?.required).toContain("order_rules");
  });

  it("still refuses a plan without a summary", () => {
    expect(TripDraft.safeParse({ ...draft, summary: undefined }).success).toBe(false);
  });
});

describe("recovering from a small model's slips", () => {
  const plan = {
    name: "draft_plan",
    arguments: {
      summary: "To Signal Hill",
      mode: "drive",
      slots: [slot("s1", "origin", "here"), slot("s2", "destination", "named", "Signal Hill")],
      order: "fixed",
      order_rules: [],
      constraints: { arrive_by: null, max_detour_minutes: null, open_on_arrival: "ignore" },
      objective: "fastest",
    },
  };
  const find = { name: "geocode_place", arguments: { slot: "s2", query: "Signal Hill" } };
  const trip = (req: OllamaRequest) => ({ stop_refs: ["here", hillRef(req)], mode: "drive" });
  const route = (req: OllamaRequest) => chat("", [{ name: "compute_route", arguments: trip(req) }]);
  const save = (req: OllamaRequest) =>
    chat("", [{ name: "save_trip", arguments: { title: "To Signal Hill", ...trip(req) } }]);

  function run(replies: ((req: OllamaRequest) => unknown)[], nudgeUnfinished = true, maxSteps = 8) {
    const o = fakeOllama(...replies);
    const planner = createPlanner({
      model: createOllamaModel({ ...OPTS, fetch: o.fetch }),
      nudgeUnfinished,
      sessions: new SessionStore({ ttlMs: 60_000, maxSessions: 10 }),
      geocode: async (q: string) => (q.toLowerCase() === "signal hill" ? [HILL] : []),
      route: async (req: RouteRequest) => fakeRoute(req),
      options: {
        maxSteps,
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
    const turn = planner.turn({
      message: "Take me to Signal Hill",
      here: { lat: 47.5615, lng: -52.7126 },
    });
    return { turn, requests: o.requests };
  }
  const sent = (req: OllamaRequest) => JSON.stringify(req.messages);
  const NUDGE = "You stopped before proposing the trip";

  it("retries an unreadable tool call once, with a note that isn't kept", async () => {
    const { turn, requests } = run([unreadable, () => chat("", [plan, find]), route, save]);
    const res = await turn;
    expect(res.proposal?.stops).toHaveLength(2);
    expect(res.steps[0]).toMatchObject({ kind: "model", ok: false, detail: "bad_tool_call" });
    expect(requests[0]!.messages.at(-1)!.content).not.toContain(BAD_TOOL_CALL_NOTE);
    expect(requests[1]!.messages.at(-1)!.content).toContain(BAD_TOOL_CALL_NOTE);
    expect(requests[2]!.messages.map((m) => m.content).join()).not.toContain(BAD_TOOL_CALL_NOTE);
  });

  it("sends the note after tool results too, and allows a retry at a later step", async () => {
    const { turn, requests } = run([
      unreadable,
      () => chat("", [plan, find]),
      unreadable,
      route,
      save,
    ]);
    expect((await turn).proposal).toBeDefined();
    expect(requests[3]!.messages.slice(-2).map((m) => m.role)).toEqual(["tool", "user"]);
  });

  it("falls back when the retry is unreadable as well", async () => {
    const { turn, requests } = run([unreadable, unreadable]);
    expect(await turn).toMatchObject({ source: "fallback", fallbackReason: "error" });
    expect(requests).toHaveLength(2);
  });

  it("prompts a model that stopped partway through the plan to go on", async () => {
    const { turn, requests } = run([
      () => chat("", [plan, find]),
      route,
      () => chat("Now I'll save the trip:"),
      save,
    ]);
    expect((await turn).proposal?.stops).toHaveLength(2);
    expect(sent(requests[3]!)).toContain(NUDGE);
  });

  it("prompts only once, then takes the reply as the answer", async () => {
    const { turn, requests } = run([
      () => chat("", [plan, find]),
      () => chat("Let me work out the route."),
      () => chat("I can't finish this one."),
    ]);
    expect((await turn).reply).toBe("I can't finish this one.");
    expect(requests).toHaveLength(3);
  });

  it("leaves a question, a reply with no plan, the last step and other models alone", async () => {
    const start = () => chat("", [plan, find]);
    const stop = () => chat("Let me work out the route.");
    const question = run([start, () => chat("Which Signal Hill do you mean?")]);
    expect((await question.turn).reply).toBe("Which Signal Hill do you mean?");
    expect((await run([() => chat("Hello.")]).turn).reply).toBe("Hello.");
    expect((await run([start, stop], true, 2).turn).reply).toBe("Let me work out the route.");
    expect((await run([start, stop], false).turn).reply).toBe("Let me work out the route.");
  });
});
