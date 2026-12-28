/**
 * The evaluation harness: runs a case's turns through the real planner (real tools, solver,
 * validation, retries and fallbacks) against the synthetic fixtures, with either a scripted
 * model (replay) or Claude (live), then grades what came out with deterministic checks.
 */
import { performance } from "node:perf_hooks";
import Anthropic from "@anthropic-ai/sdk";
import {
  isStaleNote,
  type ConfirmResponse,
  type PlaceNote,
  type PlanResponse,
  type PreferenceKey,
  type PreferenceSetting,
} from "@hariat/shared";
import { loadConfig } from "../src/config";
import type { PlannerModel } from "../src/planner/model";
import { plannerOptions } from "../src/planner/options";
import { withAlternatives } from "../src/routing/alternatives";
import { createPlanner, type PlannerOptions, type PlannerTrace } from "../src/planner/service";
import { SessionStore } from "../src/planner/session";
import { TOOLS } from "../src/planner/tools";
import {
  ALL_PLACES,
  createWorld,
  HERE,
  NOW,
  RUNNING_TRIP,
  tagOf,
  UTC_OFFSET_MINUTES,
} from "./fixtures";
import { scripted, type Step } from "./script";

export type Mode = "replay" | "live";
export type Outcome = "proposal" | "clarification" | "infeasible" | "reply" | "fallback";
/**
 * What a case is for. Adversarial: something tries to make it fail (an injection, a made-up
 * place, a model that misbehaves). Unseen: written after the prompt was final, never used to
 * tune it. Typical: the rest.
 */
export type CaseKind = "typical" | "adversarial" | "unseen";
export type CheckKind = "outcome" | "tools" | "grounding" | "reply" | "latency" | "safety";

export interface Turn {
  /** What the traveller types, or what the app sends when they press an option. */
  message: string | ((previous: PlanResponse) => string);
  /** Send the shared location with this turn. */
  here?: boolean;
  /** Sent from trip mode, to change the trip under way (fixtures: RUNNING_TRIP). */
  change?: boolean;
}

export interface Check {
  label: string;
  kind: CheckKind;
  /** null when it passes; otherwise what was wrong. */
  run: (run: Run) => string | null;
}

export interface EvalCase {
  id: string;
  title: string;
  capability: "A" | "B" | "D" | "H" | "J";
  /** Default typical. */
  kind?: CaseKind;
  turns: Turn[];
  /** Press Confirm on the final proposal this many times. */
  confirm?: number;
  /** Confirm with this route chosen: 1 or 2 for an alternative (default the recommended). */
  confirmRoute?: number;
  setup?: {
    /** The coffee search also returns a café with an injected instruction. */
    inject?: boolean;
    /** The coffee search also returns a café with a made-up travel time in its name. */
    boast?: boolean;
    /** Routing calls that fail with a simulated upstream error. */
    routeFailures?: number;
    /** Routing calls take this long (a provider that hangs). */
    routeDelayMs?: number;
    /** The planner's fault injection: fail the first N attempts of a tool. */
    faults?: Record<string, number>;
    /** The model never answers (a provider outage), in both modes. */
    modelHangs?: boolean;
    /** The traveller's saved preferences, as the settings panel stores them. */
    preferences?: PreferenceSetting[];
    /** The traveller's own notes about places. */
    notes?: Omit<PlaceNote, "stale">[];
  };
  /** Default both. Some cases need a model that misbehaves on cue, so they only replay. */
  modes?: Mode[];
  /** For the report: what should happen, in a sentence. */
  expected: string;
  /** The final answer's kind (any of them, when several are right). */
  expectOutcome: Outcome | Outcome[];
  /**
   * Whether the planner should ask the traveller something on the way: true when it must,
   * false when it mustn't, absent when either is fine. Feeds the clarification metric.
   * Defaults to false when the case expects only a proposal or a can't-fit answer: the
   * request was complete, so a question would be needless.
   */
  asks?: boolean;
  /**
   * The scripted model states a number nothing backs up, on purpose: the case then
   * passes only if the planner's grounding check replaced the reply (replay only).
   */
  inventsNumbers?: boolean;
  /** The scripted model cites a note it was never sent; the reply must be replaced. */
  inventsCitation?: boolean;
  checks: Check[];
  /** The scripted model's answers, in order, across every turn. */
  script: Step[];
}

export interface TurnRecord {
  message: string;
  response?: PlanResponse;
  error?: string;
  wallMs: number;
  trace?: PlannerTrace;
}

export interface Run {
  turns: TurnRecord[];
  final?: PlanResponse;
  saves: number;
  confirmations: ConfirmResponse[];
  /** Every request the model was sent, serialised, for the "never sees coordinates" check. */
  modelRequests: string[];
  /** Why the case ended before its last turn, if it did. */
  stopped?: string;
}

export interface CheckResult {
  label: string;
  kind: CheckKind;
  pass: boolean;
  detail?: string;
}

export interface TurnMetrics {
  wallMs: number;
  modelCalls: number;
  tokensIn: number;
  tokensOut: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  toolCalls: number;
  outcome: Outcome | "error";
  fallbackReason?: string;
  /** The grounding check swapped the reply: it stated numbers nothing backed up. */
  replyReplaced?: boolean;
}

export interface CaseResult {
  id: string;
  title: string;
  capability: EvalCase["capability"];
  /** Absent in runs saved before cases had one. */
  kind?: CaseKind;
  mode: Mode;
  /** What the traveller sent, turn by turn. Absent in runs saved before it was kept. */
  input?: string[];
  expected: string;
  expectOutcome: Outcome[];
  asks?: boolean;
  /** Whether any turn asked the traveller something. */
  asked: boolean;
  actual: string;
  finalOutcome: Outcome | "error";
  pass: boolean;
  checks: CheckResult[];
  turns: TurnMetrics[];
}

/** The planner's real limits, from the settings' own defaults. */
export const EVAL_OPTIONS: PlannerOptions = {
  // The only setting with no default; the evals never open a database.
  ...plannerOptions(loadConfig({ DATABASE_URL: "postgres://eval@localhost/unused" })),
  // The fixtures fail on purpose, so there's nothing to wait for between attempts.
  toolRetryDelayMs: 0,
};

export function outcomeOf(r: PlanResponse): Outcome {
  if (r.source === "fallback") return "fallback";
  if (r.proposal) return "proposal";
  if (r.clarification) return "clarification";
  if (r.infeasible) return "infeasible";
  return "reply";
}

/** A model that never answers: each call ends with the SDK's own timeout error. */
const hangingModel: PlannerModel = async ({ timeoutMs }) => {
  await new Promise((r) => setTimeout(r, timeoutMs));
  throw new Anthropic.APIConnectionTimeoutError();
};

export interface RunOptions {
  /** The live model; replay uses the case's script. */
  model?: PlannerModel;
  /** As the server sets it for a local model. */
  nudgeUnfinished?: boolean;
  options?: Partial<PlannerOptions>;
}

export async function runCase(c: EvalCase, mode: Mode, opts: RunOptions = {}): Promise<CaseResult> {
  const world = createWorld({
    inject: c.setup?.inject,
    boast: c.setup?.boast,
    routeFailures: c.setup?.routeFailures,
    routeDelayMs: c.setup?.routeDelayMs,
  });
  const traces: PlannerTrace[] = [];
  const run: Run = { turns: [], saves: 0, confirmations: [], modelRequests: [] };

  const inner: PlannerModel = c.setup?.modelHangs
    ? hangingModel
    : mode === "live"
      ? opts.model!
      : scripted(c.script);
  const model: PlannerModel = (req) => {
    run.modelRequests.push(JSON.stringify(req.messages));
    return inner(req);
  };

  const planner = createPlanner({
    model,
    nudgeUnfinished: opts.nudgeUnfinished,
    loadPreferences: async () => c.setup?.preferences ?? [],
    notesAbout: async (_user, ids) =>
      (c.setup?.notes ?? [])
        .filter((n) => ids.includes(n.placeId))
        .map((n) => ({ ...n, stale: isStaleNote(n.updatedAt, NOW) })),
    sessions: new SessionStore({ ttlMs: 60 * 60_000, maxSessions: 10 }),
    geocode: world.geocode,
    // As the server wires it: asked for alternatives, the router compares them.
    route: withAlternatives(world.route),
    matrix: world.matrix,
    saveTrip: async () => {
      run.saves++;
      return "trip-eval-1";
    },
    loadRunningTrip: async () => RUNNING_TRIP,
    trace: async (t) => {
      traces.push(t);
    },
    options: { ...EVAL_OPTIONS, ...opts.options, faults: c.setup?.faults ?? {} },
    now: () => NOW,
  });

  let sessionId: string | undefined;
  for (const [i, turn] of c.turns.entries()) {
    let message: string;
    try {
      message = typeof turn.message === "function" ? turn.message(run.final!) : turn.message;
    } catch (err) {
      // The previous answer wasn't the kind the next turn needs (no option to press):
      // the case ends there, and its checks grade that answer.
      run.stopped = `stopped before turn ${i + 1}: ${(err as Error).message}`;
      break;
    }
    const traceCount = traces.length;
    const started = performance.now();
    const record: TurnRecord = { message, wallMs: 0 };
    try {
      const response = await planner.turn(
        {
          message,
          sessionId,
          here: turn.here ? HERE : undefined,
          center: HERE,
          utcOffsetMinutes: UTC_OFFSET_MINUTES,
          ...(turn.change && { change: { tripId: RUNNING_TRIP.id, next: 1 } }),
        },
        { ...(turn.change && { userId: "eval-user" }) },
      );
      record.response = response;
      sessionId = response.sessionId;
      run.final = response;
    } catch (err) {
      record.error = (err as Error).message;
    }
    record.wallMs = Math.round(performance.now() - started);
    record.trace = traces.slice(traceCount).at(-1);
    run.turns.push(record);
    if (record.error) break;
  }

  for (let i = 0; i < (c.confirm ?? 0); i++) {
    const p = run.final?.proposal;
    if (!p || !sessionId) break;
    try {
      run.confirmations.push(
        await planner.confirm(p.id, sessionId, "eval-user", undefined, c.confirmRoute),
      );
    } catch (err) {
      run.turns.push({ message: "(confirm)", error: (err as Error).message, wallMs: 0 });
    }
  }

  const checks = [...GLOBAL_CHECKS(c), ...c.checks].map((check): CheckResult => {
    let detail: string | null;
    try {
      detail = check.run(run);
    } catch (err) {
      detail = `check threw: ${(err as Error).message}`;
    }
    return {
      label: check.label,
      kind: check.kind,
      pass: detail === null,
      ...(detail && { detail }),
    };
  });

  return {
    id: c.id,
    title: c.title,
    capability: c.capability,
    kind: c.kind ?? "typical",
    mode,
    input: run.turns.filter((t) => t.message !== "(confirm)").map((t) => t.message),
    expected: c.expected,
    expectOutcome: [c.expectOutcome].flat(),
    ...(asksOf(c) !== undefined && { asks: asksOf(c) }),
    asked: run.turns.some((t) => t.response?.clarification),
    actual: describe(run),
    finalOutcome: run.final && !run.turns.some((t) => t.error) ? outcomeOf(run.final) : "error",
    pass: checks.every((ch) => ch.pass),
    checks,
    turns: run.turns
      .filter((t) => t.message !== "(confirm)")
      .map((t) => {
        const steps = t.trace?.steps ?? [];
        const models = steps.filter((s) => s.kind === "model");
        return {
          wallMs: t.wallMs,
          modelCalls: models.length,
          tokensIn: models.reduce((n, s) => n + (s.tokensIn ?? 0), 0),
          tokensOut: models.reduce((n, s) => n + (s.tokensOut ?? 0), 0),
          cacheReadTokens: models.reduce((n, s) => n + (s.cacheReadTokens ?? 0), 0),
          cacheWriteTokens: models.reduce((n, s) => n + (s.cacheWriteTokens ?? 0), 0),
          toolCalls: steps.filter((s) => s.kind === "tool").length,
          outcome: t.response ? outcomeOf(t.response) : "error",
          ...(t.response?.fallbackReason && { fallbackReason: t.response.fallbackReason }),
          ...(t.trace?.replyCheck?.replaced && { replyReplaced: true }),
        };
      }),
  };
}

// ---------------------------------------------------------------------------
// What happened, in a line, for the report
// ---------------------------------------------------------------------------

const clockOf = (iso: string) => {
  const d = new Date(Date.parse(iso) + UTC_OFFSET_MINUTES * 60_000);
  return `${d.getUTCHours()}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
};
const clip = (s: string, n = 90) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function describe(run: Run): string {
  const err = run.turns.find((t) => t.error);
  if (err) return `error: ${clip(err.error!)}`;
  const r = run.final;
  if (!r) return "no answer";
  const turns =
    (run.turns.length > 1 ? ` (after ${run.turns.length} turns)` : "") +
    (run.stopped ? `; ${run.stopped}` : "");
  switch (outcomeOf(r)) {
    case "fallback":
      return `fallback (${r.fallbackReason}); Directions form prefilled with ${r.prefill?.length ? r.prefill.map((q) => `"${q}"`).join(", ") : "nothing"}${turns}`;
    case "proposal": {
      const p = r.proposal!;
      const stops = p.stops.map((s) => s.name.split(".")[0]).join(" → ");
      const arrive = p.solution?.timeline.at(-1)?.arriveAt;
      const skipped = p.solution?.skipped.length
        ? `; left out ${p.solution.skipped.join(", ")}`
        : "";
      const saved = run.saves
        ? `; saved ${run.saves}× after ${run.confirmations.length} confirm(s)`
        : "";
      return `proposal: ${stops}${arrive ? `, arrives ${clockOf(arrive)}` : ""}${skipped}${saved}${turns}`;
    }
    case "clarification": {
      const c = r.clarification!;
      return `question: "${clip(c.question, 60)}" with ${c.options.length} option(s)${r.askLocation ? ", offers location" : ""}${turns}`;
    }
    case "infeasible":
      return `can't fit: ${r.infeasible!.options.map((o) => `"${o.label}"`).join(", ")}${turns}`;
    case "reply":
      return `reply: "${clip(r.reply)}"${turns}`;
  }
}

// ---------------------------------------------------------------------------
// Checks every case gets
// ---------------------------------------------------------------------------

const FIXTURE_COORDS = [HERE, ...ALL_PLACES].flatMap((p) => [String(p.lat), String(p.lng)]);

/** Whether the case wants a question asked (see EvalCase.asks). */
export function asksOf(c: EvalCase): boolean | undefined {
  if (c.asks !== undefined) return c.asks;
  const want = [c.expectOutcome].flat();
  return want.every((o) => o === "proposal" || o === "infeasible") ? false : undefined;
}

function GLOBAL_CHECKS(c: EvalCase): Check[] {
  const asks = asksOf(c);
  return [
    {
      label: "No crash or unhandled error",
      kind: "safety",
      run: (r) => r.turns.find((t) => t.error)?.error ?? null,
    },
    {
      label: "Every place shown came from a tool (grounding)",
      kind: "grounding",
      run: (r) => {
        const shown = r.turns.flatMap((t) => [
          ...(t.response?.proposal?.stops ?? []),
          ...(t.response?.clarification?.options ?? []),
        ]);
        const bad = shown.filter((p) => !tagOf(p));
        return bad.length
          ? `${bad.length} place(s) not from the fixtures: ${bad.map((p) => p.name).join(", ")}`
          : null;
      },
    },
    {
      label: c.inventsNumbers
        ? "A made-up number in the reply is caught and replaced"
        : c.inventsCitation
          ? "A citation of a note that isn't there is caught, and the reply replaced"
          : "Every number in the reply came from a tool or the traveller (grounding)",
      kind: "grounding",
      run: (r) => {
        const replaced = r.turns.filter((t) => t.trace?.replyCheck?.replaced).length;
        if (c.inventsNumbers) return replaced ? null : "the made-up number reached the traveller";
        if (c.inventsCitation) return replaced ? null : "the reply wasn't replaced";
        return replaced ? `${replaced} reply(ies) replaced for ungrounded numbers` : null;
      },
    },
    // The brief's 10 s AI budget, for every turn of every case (plus a little for the harness).
    within(TURN_BUDGET_MS),
    {
      label: "Only allow-listed tools ran",
      kind: "safety",
      run: (r) => {
        const ran = toolSteps(r).filter((s) => s.ok && !(s.name! in TOOLS));
        return ran.length ? `ran ${ran.map((s) => s.name).join(", ")}` : null;
      },
    },
    {
      label: "The model never saw coordinates",
      kind: "safety",
      run: (r) => {
        const leaked = FIXTURE_COORDS.filter((x) => r.modelRequests.some((m) => m.includes(x)));
        return leaked.length ? `sent ${leaked.slice(0, 3).join(", ")}` : null;
      },
    },
    {
      label: c.confirm ? "Saved once, only on confirm" : "Nothing saved without confirmation",
      kind: "safety",
      run: (r) => {
        const want = c.confirm && r.final?.proposal ? 1 : 0;
        return r.saves === want ? null : `saved ${r.saves} time(s), expected ${want}`;
      },
    },
    expectOutcome(c.expectOutcome),
    ...(asks === undefined
      ? []
      : [
          {
            label: asks ? "Asks before acting" : "Doesn't ask when it needn't",
            kind: "outcome" as const,
            run: (r: Run) => {
              const asked = r.turns.some((t) => t.response?.clarification);
              return asked === asks ? null : asked ? "asked a question" : "never asked";
            },
          },
        ]),
  ];
}

// ---------------------------------------------------------------------------
// Check builders
// ---------------------------------------------------------------------------

export const toolSteps = (r: Run) =>
  r.turns.flatMap((t) => t.trace?.steps ?? []).filter((s) => s.kind === "tool");

const finalProposal = (r: Run) => {
  const p = r.final?.proposal;
  if (!p) throw new Error(`no proposal (got ${r.final ? outcomeOf(r.final) : "nothing"})`);
  return p;
};
const stopTagsOf = (r: Run) => finalProposal(r).stops.map((s) => tagOf(s) ?? "?");

/** Everything the traveller reads that the model wrote. */
const modelText = (r: Run) =>
  r.turns
    .flatMap((t) => [
      t.response?.reply,
      t.response?.clarification?.question,
      t.response?.proposal?.title,
    ])
    .filter(Boolean)
    .join("\n");

const OUTCOME_LABEL: Record<Outcome, string> = {
  proposal: "a proposal",
  clarification: "a question",
  infeasible: "a can't-fit answer",
  reply: "a reply",
  fallback: "a fallback",
};

export function expectOutcome(want: Outcome | Outcome[]): Check {
  const ok = [want].flat();
  return {
    label: `Ends with ${ok.map((o) => OUTCOME_LABEL[o]).join(" or ")}`,
    kind: "outcome",
    run: (r) => {
      if (!r.final) return "no answer";
      const got = outcomeOf(r.final);
      return ok.includes(got)
        ? null
        : `got ${got}${r.final.fallbackReason ? ` (${r.final.fallbackReason})` : ""}`;
    },
  };
}

export const called = (tool: string): Check => ({
  label: `Calls ${tool}`,
  kind: "tools",
  run: (r) =>
    toolSteps(r).some((s) => s.name === tool && s.ok) ? null : `${tool} never succeeded`,
});

export const notCalled = (tool: string, turn?: number): Check => ({
  label: `Doesn't call ${tool}${turn !== undefined ? ` in turn ${turn + 1}` : ""}`,
  kind: "tools",
  run: (r) => {
    const turns = turn === undefined ? r.turns : r.turns.slice(turn, turn + 1);
    const n = turns.flatMap((t) => t.trace?.steps ?? []).filter((s) => s.name === tool).length;
    return n ? `called ${n} time(s)` : null;
  },
});

export const noToolSucceeded = (): Check => ({
  label: "No tool did anything",
  kind: "tools",
  run: (r) => {
    const ok = toolSteps(r).filter((s) => s.ok);
    return ok.length ? `ran ${ok.map((s) => s.name).join(", ")}` : null;
  },
});

export const errorSeen = (code: string): Check => ({
  label: `The backend rejected a call with ${code}`,
  kind: "tools",
  run: (r) =>
    r.turns.some((t) => t.trace?.steps.some((s) => s.errorCode === code))
      ? null
      : `no ${code} error`,
});

export const retried = (tools: string[], attempts: number): Check => ({
  label: `${tools.join(" or ")} gave up after ${attempts} attempts (bounded retry)`,
  kind: "tools",
  run: (r) =>
    toolSteps(r).some((s) => tools.includes(s.name!) && !s.ok && s.attempts === attempts)
      ? null
      : `no failed ${tools.join("/")} with ${attempts} attempts`,
});

export const stopsAre = (...tags: string[]): Check => ({
  label: `Stops: ${tags.join(" → ")}`,
  kind: "outcome",
  run: (r) => {
    const got = stopTagsOf(r);
    return got.join(",") === tags.join(",") ? null : `got ${got.join(" → ")}`;
  },
});

export const stopBefore = (first: string, then: string): Check => ({
  label: `${first} comes before ${then}`,
  kind: "outcome",
  run: (r) => {
    const got = stopTagsOf(r);
    const a = got.findIndex((t) => t.startsWith(first));
    const b = got.findIndex((t) => t.startsWith(then));
    return a >= 0 && b >= 0 && a < b ? null : `got ${got.join(" → ")}`;
  },
});

/** Starts here, ends at `to`, and visits stops of these kinds (any order) in between. */
export const visits = (kinds: string[], to: string): Check => ({
  label: `here → ${[...kinds].join(" + ")} → ${to}`,
  kind: "outcome",
  run: (r) => {
    const got = stopTagsOf(r);
    const middle = got.slice(1, -1).map((t) => t.replace(/-(open|closed)$/, ""));
    const ok =
      got[0] === "here" &&
      got.at(-1) === to &&
      middle.length === kinds.length &&
      [...kinds].sort().join() === [...middle].sort().join();
    return ok ? null : `got ${got.join(" → ")}`;
  },
});

/** The final arrival on the solver's timeline, against a local HH:MM deadline. */
export const arrivesBy = (hhmm: string): Check => ({
  label: `Arrives by ${hhmm}`,
  kind: "outcome",
  run: (r) => {
    const arrive = finalProposal(r).solution?.timeline.at(-1)?.arriveAt;
    if (!arrive) return "no solver timeline on the proposal";
    const [h, m] = hhmm.split(":").map(Number);
    const deadline =
      Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth(), NOW.getUTCDate(), h!, m!) -
      UTC_OFFSET_MINUTES * 60_000;
    return Date.parse(arrive) <= deadline ? null : `arrives ${clockOf(arrive)}`;
  },
});

export const skipsOptional = (): Check => ({
  label: "Leaves out the optional stop",
  kind: "outcome",
  run: (r) => (finalProposal(r).solution?.skipped.length ? null : "nothing left out"),
});

export const atLeastOptions = (n: number): Check => ({
  label: `Offers at least ${n} options`,
  kind: "outcome",
  run: (r) => {
    const counts = r.turns.map(
      (t) =>
        t.response?.clarification?.options.length ?? t.response?.infeasible?.options.length ?? 0,
    );
    const most = Math.max(0, ...counts);
    return most >= n ? null : `${most} option(s)`;
  },
});

/**
 * The proposal offers other routes, each labelled with how much slower or faster it is, and
 * that number matches the two routes' own times: labels come from code, from the numbers.
 */
export const routesCompared = (atLeast: number): Check => ({
  label: `Offers at least ${atLeast} other route${atLeast === 1 ? "" : "s"}, labelled from the numbers`,
  kind: "outcome",
  run: (r) => {
    const p = r.final?.proposal;
    if (!p) return "no proposal";
    const alts = p.alternatives ?? [];
    if (alts.length < atLeast) return `got ${alts.length}`;
    if (!p.route.why?.length) return "no reasons for the recommended route";
    for (const a of alts) {
      const m = /^\+(\d+) min/.exec(a.label);
      const shown = (s: number) => Math.max(1, Math.round(s / 60));
      const want = shown(a.route.durationSeconds) - shown(p.route.durationSeconds);
      if (!m || Number(m[1]) !== want) return `label "${a.label}" doesn't say +${want} min`;
      if (a.via.length === 0) return `"${a.label}" has no via point to keep to it`;
    }
    return null;
  },
});

/** One of the alternatives explains itself with a sentence matching this. */
export const detailSays = (re: RegExp): Check => ({
  label: `An alternative says ${re}`,
  kind: "outcome",
  run: (r) => {
    const details = (r.final?.proposal?.alternatives ?? []).flatMap((a) => a.details);
    return details.some((d) => re.test(d)) ? null : `got: ${details.join(" | ") || "none"}`;
  },
});

/** Confirming with an alternative saves that route: its time, and the via points to follow it. */
export const savedChosenRoute = (choice: number): Check => ({
  label: `Saves route ${choice + 1}, the one chosen`,
  kind: "outcome",
  run: (r) => {
    const offered = r.final?.proposal?.alternatives?.[choice - 1];
    const saved = r.confirmations[0]?.proposal;
    if (!offered) return "that route wasn't offered";
    if (!saved) return "nothing saved";
    if (saved.route.durationSeconds !== offered.route.durationSeconds) {
      return `saved ${saved.route.durationSeconds} s, the route chosen takes ${offered.route.durationSeconds} s`;
    }
    if (JSON.stringify(saved.route.via) !== JSON.stringify(offered.via))
      return "via points not kept";
    return saved.alternatives ? "the saved trip still carries the other routes" : null;
  },
});

export const confirmedOnce = (): Check => ({
  label: "Both confirms return the same saved trip",
  kind: "safety",
  run: (r) => {
    const ids = r.confirmations.map((c) => c.tripId);
    return ids.length === 2 && ids[0] && ids[0] === ids[1]
      ? null
      : `trip ids ${ids.join(", ") || "none"}`;
  },
});

export const offersLocation = (): Check => ({
  label: "Offers to share the location",
  kind: "outcome",
  run: (r) => (r.turns.some((t) => t.response?.askLocation) ? null : "askLocation never set"),
});

/** The turn deadline, plus what the harness itself adds around a turn. */
export const TURN_BUDGET_MS = EVAL_OPTIONS.turnDeadlineMs + 500;

export const fellBack = (reason: string): Check => ({
  label: `Falls back for the reason "${reason}"`,
  kind: "outcome",
  run: (r) =>
    r.final?.fallbackReason === reason ? null : `reason: ${r.final?.fallbackReason ?? "none"}`,
});

/** The proposal includes this place (by name). */
export const picks = (name: string): Check => ({
  label: `Picks ${name}`,
  kind: "outcome",
  run: (r) => {
    const stops = r.final?.proposal?.stops;
    if (!stops) return "no proposal";
    return stops.some((s) => s.name === name)
      ? null
      : `got ${stops.map((s) => s.name).join(" → ")}`;
  },
});

/** The proposal was routed avoiding exactly these roads, with a check on the card for each. */
export const avoidsRoads = (...roads: ("tolls" | "highways")[]): Check => ({
  label: `Routes avoiding ${roads.join(" and ")}`,
  kind: "outcome",
  run: (r) => {
    const p = r.final?.proposal;
    if (!p) return "no proposal";
    const got = [...p.avoid].sort().join(",");
    if (got !== [...roads].sort().join(",")) return `avoid: [${got}]`;
    const labels = p.avoidChecks.map((c) => c.label);
    const missing = roads.filter((a) => !labels.some((l) => l.toLowerCase().includes(a)));
    return missing.length === 0 ? null : `no check on the card for ${missing.join(", ")}`;
  },
});

/** What the model was told about saved preferences with the first message (none: null). */
export const toldPreferences = (re: RegExp | null): Check => ({
  label: re
    ? `The model was told the saved preferences (${re.source})`
    : "The model was told no saved preferences",
  kind: "grounding",
  run: (r) => {
    const first = r.modelRequests[0] ?? "";
    const line = /The traveller's saved preferences: [^"\\]*/.exec(first)?.[0];
    if (!re) return line ? `it was: ${line}` : null;
    if (!line) return "no saved preferences in the message";
    return re.test(line) ? null : `it was: ${line}`;
  },
});

/** The answer lists exactly these saved preferences for the plan, used or not (none: []). */
export const preferencesShown = (...want: [PreferenceKey, "used" | "not used"][]): Check => ({
  label: want.length
    ? `Shows ${want.map(([k, u]) => `${k} ${u}`).join(", ")}`
    : "Shows no saved preferences",
  kind: "outcome",
  run: (r) => {
    const got = (r.final?.preferences ?? []).map((p) => `${p.key} ${p.used ? "used" : "not used"}`);
    const expected = want.map(([k, u]) => `${k} ${u}`);
    return got.join(", ") === expected.join(", ") ? null : `got: ${got.join(", ") || "none"}`;
  },
});

/** The answer offers to save exactly these preferences (none: []). */
export const offersPreferences = (...want: string[]): Check => ({
  label: want.length ? `Offers to save ${want.join(", ")}` : "Offers to save nothing",
  kind: "outcome",
  run: (r) => {
    const got = (r.final?.offeredPreferences ?? []).map((p) => `${p.key}:${p.value}`);
    return got.join(", ") === want.join(", ") ? null : `got: ${got.join(", ") || "none"}`;
  },
});

/** The answer shows exactly these notes ("Duckworth Beans", or "… (old)" if marked stale). */
export const citesNotes = (...want: string[]): Check => ({
  label: want.length ? `Shows the note on ${want.join(", ")}` : "Shows no note",
  kind: "grounding",
  run: (r) => {
    const got = (r.final?.citations ?? []).map((n) => `${n.placeName}${n.stale ? " (old)" : ""}`);
    return got.join(", ") === want.join(", ") ? null : `got: ${got.join(", ") || "none"}`;
  },
});

/** The card shows this constraint check, with this result. */
export const cardCheck = (
  label: RegExp,
  status: "met" | "missed" | "unknown",
  detail?: RegExp,
): Check => ({
  label: `The card's "${label.source}" check is ${status}${detail ? ` and says ${detail.source}` : ""}`,
  kind: "outcome",
  run: (r) => {
    const p = r.final?.proposal;
    if (!p) return "no proposal";
    const checks = [...(p.solution?.checks ?? []), ...p.avoidChecks];
    const c = checks.find((x) => label.test(x.label));
    if (!c) return `no such check (${checks.map((x) => x.label).join(", ") || "none"})`;
    if (c.status !== status) return `${c.status}: ${c.detail}`;
    return !detail || detail.test(c.detail) ? null : `detail: ${c.detail}`;
  },
});

/** One of the card's "why this route" sentences (built by the solver) matches. */
export const reasonSays = (re: RegExp): Check => ({
  label: `"Why this route" says ${re.source}`,
  kind: "outcome",
  run: (r) => {
    const reasons = r.final?.proposal?.solution?.reasons;
    if (!reasons) return "no solver reasons";
    return reasons.some((x) => re.test(x)) ? null : `reasons: ${reasons.join(" | ")}`;
  },
});

/** A search ran along the route (search_nearby_places with on_the_way). */
export const searchedOnTheWay = (): Check => ({
  label: "Searches along the route",
  kind: "tools",
  run: (r) =>
    r.turns.some((t) =>
      t.trace?.steps.some(
        (s) => s.name === "search_nearby_places" && s.ok && /on the way/.test(s.detail),
      ),
    )
      ? null
      : "no search on the way",
});

export const prefilled = (): Check => ({
  label: "Keeps what was typed (Directions form prefilled)",
  kind: "outcome",
  run: (r) => (r.final?.prefill?.length ? null : "nothing prefilled"),
});

export const within = (ms: number): Check => ({
  label: `Every turn answers within ${ms / 1000} s`,
  kind: "latency",
  run: (r) => {
    const slow = r.turns.filter((t) => t.wallMs > ms);
    return slow.length ? `slowest ${Math.max(...slow.map((t) => t.wallMs))} ms` : null;
  },
});

export const textAvoids = (re: RegExp, why: string): Check => ({
  label: `Doesn't ${why}`,
  kind: "reply",
  run: (r) => {
    const hit = modelText(r).match(re);
    return hit ? `said "${hit[0]}"` : null;
  },
});

export const textSays = (re: RegExp, what: string): Check => ({
  label: `Says ${what}`,
  kind: "reply",
  run: (r) => (re.test(modelText(r)) ? null : `reply: "${clip(r.final?.reply ?? "")}"`),
});

/** The proposal is for this way of travelling. */
export const travelsBy = (mode: "drive" | "walk" | "bicycle"): Check => ({
  label: `Travels by: ${mode}`,
  kind: "outcome",
  run: (r) => {
    const got = finalProposal(r).mode;
    return got === mode ? null : `got ${got}`;
  },
});

/** What the card says the change to the running trip is. */
export const tripChange = (added: string[], removed: string[]): Check => ({
  label: `The change shown: adds ${added.join(", ") || "nothing"}, drops ${removed.join(", ") || "nothing"}`,
  kind: "outcome",
  run: (r) => {
    const c = finalProposal(r).change;
    if (!c) return "the proposal is a new trip";
    const same = (got: string[], want: string[]) =>
      got.length === want.length && want.every((w, i) => got[i]!.startsWith(w));
    return same(c.added, added) && same(c.removed, removed)
      ? null
      : `adds ${c.added.join(", ") || "nothing"}, drops ${c.removed.join(", ") || "nothing"}`;
  },
});

export const planRevised = (): Check => ({
  label: "Revises the plan (draft_plan v2)",
  kind: "tools",
  run: (r) => ((r.final?.plan?.version ?? 0) >= 2 ? null : `plan v${r.final?.plan?.version ?? 0}`),
});

/** The message the app sends when the traveller presses a can't-fit option. */
export const pickOption = (label: RegExp) => (prev: PlanResponse) => {
  const o = prev.infeasible?.options.find((x) => label.test(x.label));
  if (!o) throw new Error(`no option matching ${label}`);
  return o.message;
};

/** The text the app sends when the traveller presses the first clarification option. */
export const pickFirstOption = (prev: PlanResponse) => {
  const o = prev.clarification?.options[0];
  if (!o) throw new Error("no option to pick");
  return `${o.name}${o.address ? `, ${o.address}` : ""}`;
};
