/** Metrics over a run's results, and docs/TEST_CASES.md built from the saved runs. */
import type { CaseKind, CaseResult, CheckKind, Mode } from "./harness";

export interface EvalRun {
  mode: Mode;
  model: string;
  effort?: string;
  promptVersion: string;
  /** The commit it ran on, with "+" when there were uncommitted changes. */
  gitSha?: string;
  /** The warm-up before a live run, as the API does at start-up. */
  warmUp?: { ms: number; cacheWriteTokens: number; cacheReadTokens: number };
  startedAt: string;
  durationMs: number;
  options: Record<string, unknown>;
  cases: CaseResult[];
}

/**
 * List prices per million tokens, for the cost estimate: input, output, cache read, and
 * cache write (5-minute TTL, 1.25× input).
 */
const PRICE_PER_MTOK: Record<string, [number, number, number, number]> = {
  "claude-opus-5-5": [4, 20, 0.2, 5],
  "claude-sonnet-5-5": [2, 10, 0.1, 2.5],
  "claude-haiku-5-5": [0.1, 0.5, 0.01, 0.125],
};

const pct = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)}% (${n}/${d})` : "n/a");

function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

export interface Metrics {
  cases: string;
  byCapability: Record<string, string>;
  checksByKind: Partial<Record<CheckKind, string>>;
  askedWhenNeeded: string;
  quietWhenNot: string;
  latencyP50: number;
  latencyP95: number;
  modelCallsPerTurn: number;
  tokensInPerTurn: number;
  cacheReadPerTurn: number;
  cacheWritePerTurn: number;
  /** Share of input tokens read from the cache. */
  cacheHitRate: string;
  tokensOutPerTurn: number;
  costPerTurn?: number;
  totalCost?: number;
  fallbackTurns: string;
  unexpectedFallbacks: number;
  groundingViolations: number;
  /** Turns whose reply the grounding check replaced, of turns that reached a model. */
  repliesReplaced: string;
}

export function metricsOf(run: EvalRun): Metrics {
  const cases = run.cases;
  const passed = cases.filter((c) => c.pass).length;
  const byCapability: Record<string, string> = {};
  for (const cap of ["A", "B", "D", "H", "J"]) {
    const of = cases.filter((c) => c.capability === cap);
    if (of.length) byCapability[cap] = pct(of.filter((c) => c.pass).length, of.length);
  }
  const checksByKind: Metrics["checksByKind"] = {};
  const kinds: CheckKind[] = ["outcome", "tools", "grounding", "reply", "safety", "latency"];
  for (const kind of kinds) {
    const checks = cases.flatMap((c) => c.checks.filter((ch) => ch.kind === kind));
    if (checks.length)
      checksByKind[kind] = pct(checks.filter((ch) => ch.pass).length, checks.length);
  }
  const mustAsk = cases.filter((c) => c.asks === true);
  const mustNot = cases.filter((c) => c.asks === false);

  // Latency and tokens over turns that reached a model (the outage case never does).
  const turns = cases.flatMap((c) => c.turns).filter((t) => t.modelCalls > 0);
  const avg = (f: (t: (typeof turns)[number]) => number) =>
    turns.length ? turns.reduce((n, t) => n + f(t), 0) / turns.length : 0;
  const price = PRICE_PER_MTOK[run.model];
  const tokensIn = turns.reduce((n, t) => n + t.tokensIn, 0);
  // Runs saved before caching have no cache counts.
  const cacheRead = turns.reduce((n, t) => n + (t.cacheReadTokens ?? 0), 0);
  const cacheWrite = turns.reduce((n, t) => n + (t.cacheWriteTokens ?? 0), 0);
  const tokensOut = turns.reduce((n, t) => n + t.tokensOut, 0);
  const totalCost = price
    ? (tokensIn * price[0] + tokensOut * price[1] + cacheRead * price[2] + cacheWrite * price[3]) /
      1e6
    : undefined;

  const allTurns = cases.flatMap((c) => c.turns);
  const fallbacks = allTurns.filter((t) => t.outcome === "fallback").length;
  const unexpected = cases.filter(
    (c) => !c.expectOutcome.includes("fallback") && c.turns.some((t) => t.outcome === "fallback"),
  ).length;

  return {
    cases: pct(passed, cases.length),
    byCapability,
    checksByKind,
    askedWhenNeeded: pct(mustAsk.filter((c) => c.asked).length, mustAsk.length),
    quietWhenNot: pct(mustNot.filter((c) => !c.asked).length, mustNot.length),
    latencyP50: percentile(
      turns.map((t) => t.wallMs),
      50,
    ),
    latencyP95: percentile(
      turns.map((t) => t.wallMs),
      95,
    ),
    modelCallsPerTurn: avg((t) => t.modelCalls),
    tokensInPerTurn: avg((t) => t.tokensIn),
    cacheReadPerTurn: avg((t) => t.cacheReadTokens ?? 0),
    cacheWritePerTurn: avg((t) => t.cacheWriteTokens ?? 0),
    cacheHitRate: pct(cacheRead, cacheRead + cacheWrite + tokensIn),
    tokensOutPerTurn: avg((t) => t.tokensOut),
    ...(totalCost !== undefined &&
      run.mode === "live" && {
        totalCost,
        costPerTurn: turns.length ? totalCost / turns.length : 0,
      }),
    fallbackTurns: pct(fallbacks, allTurns.length),
    unexpectedFallbacks: unexpected,
    repliesReplaced: pct(turns.filter((t) => t.replyReplaced).length, turns.length),
    groundingViolations: cases.filter((c) =>
      c.checks.some((ch) => ch.kind === "grounding" && !ch.pass),
    ).length,
  };
}

const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const mark = (c?: CaseResult) => (!c ? "–" : c.pass ? "✅ pass" : "❌ fail");

const KIND_LABEL: Record<CheckKind, string> = {
  outcome: "Outcome checks (right answer, stops, timing)",
  tools: "Tool-call correctness",
  grounding: "Grounding (places only from tools)",
  reply: "What the model says",
  safety: "Safety invariants",
  latency: "Latency budget",
};

const said = (c?: CaseResult) => (c?.input ?? []).map((t) => `"${esc(t)}"`).join(", then ");

/** The unseen cases on a real model: behaviour and speed graded apart. */
function unseenSection(run: EvalRun): string[] {
  const behaved = (c: CaseResult) => c.checks.every((ch) => ch.pass || ch.kind === "latency");
  const inTime = (c: CaseResult) => c.checks.every((ch) => ch.pass || ch.kind !== "latency");
  const slowest = (c: CaseResult) => Math.max(0, ...c.turns.map((t) => t.wallMs));
  const n = run.cases.length;
  const local = run.model.startsWith("ollama:");
  return [
    "## Unseen cases, on a real model",
    "",
    `Written after the prompt (${run.promptVersion}) was final and never used to tune it. One sample per case, on **${run.model}** at ${run.startedAt.replace("T", " ").slice(0, 16)} UTC, reported as it came out, failures included.` +
      (local
        ? " This is a small local model, not the Claude model the planner is designed for, so it says how the planner holds up on a weak model, not how Claude would do. Its time limit was raised to match, so speed is marked apart from behaviour."
        : ""),
    "",
    `**Behaviour: ${pct(run.cases.filter(behaved).length, n)}. Within the 10 s budget: ${pct(run.cases.filter(inTime).length, n)}.**`,
    "",
    "| ID | Case | Traveller says | Expected | Actual | Behaviour | Slowest turn |",
    "|---|---|---|---|---|---|---|",
    ...run.cases.map(
      (c) =>
        `| ${c.id} | ${esc(c.title)} | ${said(c)} | ${esc(c.expected)} | ${esc(c.actual)} | ${behaved(c) ? "✅ pass" : "❌ fail"} | ${secs(slowest(c))}${inTime(c) ? "" : " (over)"} |`,
    ),
    "",
    ...run.cases
      .filter((c) => !behaved(c))
      .flatMap((c) => [
        `**${c.id} failed:**`,
        "",
        ...c.checks
          .filter((ch) => !ch.pass && ch.kind !== "latency")
          .map((ch) => `- ${esc(ch.label)}: ${esc(ch.detail ?? "")}`),
        "",
      ]),
  ];
}

export function renderTestCases(runs: {
  live?: EvalRun;
  replay?: EvalRun;
  /** Only the unseen cases, live. */
  unseen?: EvalRun;
}): string {
  const { live, replay, unseen } = runs;
  const ofKind = (k: CaseKind) =>
    (replay ?? live)!.cases.filter((c) => (c.kind ?? "typical") === k).length;
  const m = { live: live && metricsOf(live), replay: replay && metricsOf(replay) };
  const cols = [live && "Live (Claude)", replay && "Replay (scripted)"].filter(Boolean) as string[];
  const row = (label: string, f: (x: Metrics, r: EvalRun) => string) => {
    const cells: string[] = [];
    if (live) cells.push(f(m.live!, live));
    if (replay) cells.push(f(m.replay!, replay));
    return `| ${label} | ${cells.join(" | ")} |`;
  };

  const lines: string[] = [];
  lines.push(
    "# Test cases",
    "",
    "_Generated by `pnpm eval` (replay) and `pnpm eval:live` (live) from `apps/api/eval/`. Don't edit by hand: rerun instead._",
    "",
    "Every case runs through the real planner: the same tools, argument validation, solver, bounded retries, fallbacks and confirmation step as the app. Only the outside world is replaced, by **synthetic fixtures** (`apps/api/eval/fixtures.ts`): invented St. John's businesses with made-up opening hours, and travel times from a straight-line formula. The clock is fixed at 12:30 on Tuesday 22 December 2026, St. John's time.",
    "",
    "- **Live** sends each case to Claude. It measures the model's half: does it plan, ask, recover and stay grounded on its own.",
    "- **Replay** uses a scripted model instead and runs in CI on every push (`apps/api/test/eval.test.ts`). It measures the backend's half: what the server does with a correct model and with one that misbehaves on cue (made-up refs, bad arguments, a refusal, an endless loop). Those cases are replay-only.",
    "",
    `Each case has a kind. **Typical** (${ofKind("typical")}): ordinary requests. **Adversarial** (${ofKind("adversarial")}): something tries to make it fail, such as an injected instruction, a place that doesn't exist or a model that misbehaves. **Unseen** (${ofKind("unseen")} in replay, plus any that are live-only): written after the prompt was final and never used to tune it. Replay can't show how a model copes with an unseen request, only that the server handles it; [the live results](#unseen-cases-on-a-real-model) do.`,
    "",
    "The same deterministic checks grade both modes. A model's wording is never compared to a script; checks look at the outcome, the stops (by kind of place, so any sensible pick passes), timings, tool calls and a few patterns in the reply.",
    "",
    "## Runs",
    "",
    `| | ${cols.join(" | ")} |`,
    `|---|${cols.map(() => "---").join("|")}|`,
    row("Run at", (_, r) => r.startedAt.replace("T", " ").slice(0, 16) + " UTC"),
    row("Model", (_, r) => (r.mode === "live" ? `${r.model} (effort ${r.effort})` : "scripted")),
    row("Prompt version", (_, r) => r.promptVersion),
    row("Warm-up before the run", (_, r) =>
      r.warmUp ? `${secs(r.warmUp.ms)} (cache write ${r.warmUp.cacheWriteTokens} tokens)` : "none",
    ),
    row("Wall clock, whole run", (_, r) => secs(r.durationMs)),
    "",
    "## Metrics",
    "",
    `| Metric | ${cols.join(" | ")} |`,
    `|---|${cols.map(() => "---").join("|")}|`,
    row("**Task success** (cases with every check passing)", (x) => `**${x.cases}**`),
    row("Capability A, orchestration", (x) => x.byCapability.A ?? "n/a"),
    row("Capability B, constraints", (x) => x.byCapability.B ?? "n/a"),
    row("Capability D, saved preferences", (x) => x.byCapability.D ?? "n/a"),
    row("Capability H, notes on places", (x) => x.byCapability.H ?? "n/a"),
    row("Capability J, safety", (x) => x.byCapability.J ?? "n/a"),
    ...(Object.keys(KIND_LABEL) as CheckKind[]).map((k) =>
      row(KIND_LABEL[k], (x) => x.checksByKind[k] ?? "n/a"),
    ),
    row("Clarification: asked when it had to", (x) => x.askedWhenNeeded),
    row("Clarification: didn't ask when the request was complete", (x) => x.quietWhenNot),
    row("Grounding violations (cases)", (x) => String(x.groundingViolations)),
    row("Replies replaced for ungrounded numbers (turns)", (x) => x.repliesReplaced ?? "n/a"),
    row("Turns that fell back", (x) => x.fallbackTurns),
    row("Cases with an unexpected fallback", (x) => String(x.unexpectedFallbacks)),
    row("Latency per turn, p50 / p95", (x, r) =>
      r.mode === "live"
        ? `${secs(x.latencyP50)} / ${secs(x.latencyP95)}`
        : `${x.latencyP50} / ${x.latencyP95} ms (no model)`,
    ),
    row("Model calls per turn (mean)", (x) => x.modelCallsPerTurn.toFixed(1)),
    row("Tokens per turn, uncached in / cache read / cache write / out (mean)", (x, r) =>
      r.mode === "live"
        ? [x.tokensInPerTurn, x.cacheReadPerTurn, x.cacheWritePerTurn, x.tokensOutPerTurn]
            .map((n) => Math.round(n))
            .join(" / ")
        : "n/a",
    ),
    row("Input read from the prompt cache", (x, r) => (r.mode === "live" ? x.cacheHitRate : "n/a")),
    row("Estimated cost per turn / whole run", (x) =>
      x.costPerTurn !== undefined
        ? `$${x.costPerTurn.toFixed(3)} / $${x.totalCost!.toFixed(2)}`
        : "n/a",
    ),
    "",
    "Latency is wall clock per turn on a developer machine, model calls included; tools are instant fixtures, so real place and route lookups would add to it. Cost is every token at list price (uncached input, cache reads and writes, output with thinking). A live run warms the model first, as the API does at start-up (DECISIONS 29).",
    "",
    "## Cases",
    "",
    `| ID | Kind | Case | Traveller says | Expected | Actual${live ? " (live)" : ""} | ${cols.join(" | ")} |`,
    `|---|---|---|---|---|---|${cols.map(() => "---").join("|")}|`,
  );
  // Replay runs every case; live skips the replay-only ones.
  for (const c of (replay ?? live)!.cases) {
    const l = live?.cases.find((x) => x.id === c.id);
    const r = replay?.cases.find((x) => x.id === c.id);
    const actual = (l ?? r)!.actual + (live && !l ? " _(replay)_" : "");
    const results = [live && (l ? mark(l) : "not run"), replay && mark(r)].filter(Boolean);
    lines.push(
      `| ${c.id} | ${c.kind ?? "typical"} | ${esc(c.title)} | ${said(r ?? l)} | ${esc(c.expected)} | ${esc(actual)} | ${results.join(" | ")} |`,
    );
  }

  if (unseen) lines.push("", ...unseenSection(unseen));

  lines.push("", "## Failures", "");
  let any = false;
  for (const run of [live, replay].filter(Boolean) as EvalRun[]) {
    for (const c of run.cases.filter((x) => !x.pass)) {
      any = true;
      lines.push(`**${c.id} (${run.mode}): ${c.title}.** ${c.actual}`, "");
      for (const ch of c.checks.filter((x) => !x.pass)) lines.push(`- ${ch.label}: ${ch.detail}`);
      lines.push("");
    }
  }
  if (!any) lines.push("None in the live and replay runs above.", "");

  lines.push(
    "## Checks every case gets",
    "",
    "- No crash or unhandled error.",
    "- **Grounding:** every place in a proposal or a question is one the fixtures returned (matched by exact coordinates), or the traveller's shared location.",
    "- **Allow-list:** no tool ran that isn't in the planner's tool registry.",
    "- **No coordinates to the model:** no request to the model contains a fixture coordinate.",
    "- **Confirmation:** nothing is saved unless the case presses Confirm, and then exactly once.",
    "- **Outcome:** the turn ends the way the case expects (a proposal, a question, a can't-fit answer, a reply or a fallback).",
    "- **Clarification:** when a case says the planner must (or mustn't) ask, it did (or didn't).",
    "",
  );
  return lines.join("\n");
}
