/**
 * Runs the evaluation and writes docs/TEST_CASES.md.
 *
 *   pnpm eval                 replay: scripted model, free, deterministic (also runs in CI)
 *   pnpm eval:live            live: Claude on every case that isn't replay-only (costs tokens);
 *                             with MODEL_PROVIDER=ollama, the local Ollama model instead (free)
 *   pnpm eval:live --unseen   live, only the unseen cases; saved, and shown in the report under
 *                             "Unseen cases", on whichever model is configured
 *   pnpm eval -- --case A1,B2 only these cases (the report is still rebuilt from saved runs)
 *
 * Each run is saved to eval/results/<mode>.json; the report shows the latest of each. An Ollama
 * run is saved to eval/results/live-ollama.json and printed, but kept out of the report, so
 * TEST_CASES.md stays a record of the Claude planner.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, loadDotEnv } from "../src/config";
import { createAnthropicModel, warmUpModel, type WarmUpResult } from "../src/planner/model";
import { plannerOptions } from "../src/planner/options";
import { PLANNER_PROMPT_VERSION, PLANNER_SYSTEM } from "../src/planner/prompt";
import { createOllamaModel, warmUpOllama } from "../src/planner/ollama";
import { TOOL_DEFINITIONS } from "../src/planner/tools";
import { CASES } from "./cases";
import { EVAL_OPTIONS, runCase, type Mode, type RunOptions } from "./harness";
import { metricsOf, renderTestCases, type EvalRun } from "./report";

const HERE_DIR = dirname(fileURLToPath(import.meta.url));
const RESULTS_DIR = resolve(HERE_DIR, "results");
const REPORT = resolve(HERE_DIR, "../../../docs/TEST_CASES.md");

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** The commit this runs on; undefined outside a git checkout. */
function gitSha(): string | undefined {
  try {
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: HERE_DIR, encoding: "utf8" }).trim();
    return git("rev-parse", "--short", "HEAD") + (git("status", "--porcelain") ? "+" : "");
  } catch {
    return undefined;
  }
}

/** Whether an Ollama server answers at all. */
const up = (baseUrl: string) =>
  fetch(new URL("/api/version", baseUrl), { signal: AbortSignal.timeout(3_000) }).then(
    (res) => res.ok,
    () => false,
  );

async function main() {
  const mode = (arg("mode") ?? "replay") as Mode;
  if (mode !== "replay" && mode !== "live") throw new Error(`unknown mode ${mode}`);
  const only = arg("case")?.split(",");
  const unseen = process.argv.includes("--unseen");
  if (unseen && (mode !== "live" || only)) throw new Error("--unseen is for a live run, alone");

  let runOptions: RunOptions = {};
  let model = "scripted";
  let effort: string | undefined;
  let warmUp: WarmUpResult | undefined;
  let options: Record<string, unknown> = { ...EVAL_OPTIONS };
  let ollama = false;
  let ollamaUrl: string | undefined;
  if (mode === "live") {
    loadDotEnv();
    const config = loadConfig();
    ollama = config.MODEL_PROVIDER === "ollama";
    if (ollama) ollamaUrl = config.OLLAMA_BASE_URL;
    if (!ollama && !process.env.ANTHROPIC_API_KEY)
      throw new Error("ANTHROPIC_API_KEY isn't set (see .env)");
    model = ollama ? `ollama:${config.OLLAMA_MODEL}` : config.AI_MODEL;
    if (!ollama) effort = config.AI_EFFORT;
    // The planner's limits as the app runs them, from .env; FAULT_INJECT is never used here.
    const live = { ...plannerOptions(config), faults: {} };
    options = { ...options, ...live };
    const ollamaOptions = {
      baseUrl: config.OLLAMA_BASE_URL,
      model: config.OLLAMA_MODEL,
      maxTokens: config.PLAN_MAX_TOKENS,
      keepAlive: config.OLLAMA_KEEP_ALIVE,
      numCtx: config.OLLAMA_NUM_CTX,
      ...(config.OLLAMA_THINK && { think: config.OLLAMA_THINK === "on" }),
    };
    runOptions = {
      model: ollama
        ? createOllamaModel(ollamaOptions)
        : createAnthropicModel({
            model,
            effort: config.AI_EFFORT,
            maxTokens: config.PLAN_MAX_TOKENS,
          }),
      nudgeUnfinished: ollama,
      options: live,
    };
    // The API warms the model at start-up (DECISIONS 29); a live run starts the same way.
    if (ollama) {
      const r = await warmUpOllama(ollamaOptions, config.OLLAMA_WARMUP_TIMEOUT_MS);
      console.log(`warm-up: ${config.OLLAMA_MODEL} loaded in ${r.ms} ms`);
    } else if (config.PLAN_WARMUP === "on") {
      warmUp = await warmUpModel(
        { model, effort: config.AI_EFFORT, maxTokens: config.PLAN_MAX_TOKENS },
        PLANNER_SYSTEM,
        TOOL_DEFINITIONS,
        config.PLAN_WARMUP_TIMEOUT_MS,
      );
      console.log(`warm-up: ${warmUp.ms} ms, cache write ${warmUp.cacheWriteTokens} tokens`);
    }
  }

  const cases = CASES.filter(
    (c) =>
      (c.modes ?? ["replay", "live"]).includes(mode) &&
      (!only || only.includes(c.id)) &&
      (!unseen || c.kind === "unseen"),
  );
  if (!cases.length) throw new Error("no cases to run");

  const startedAt = new Date();
  const sha = gitSha();
  const results = [];
  for (const c of cases) {
    const r = await runCase(c, mode, runOptions);
    // An outage says nothing about the model, so a run cut short by one isn't saved.
    if (ollamaUrl && r.turns.some((t) => t.fallbackReason === "error") && !(await up(ollamaUrl)))
      throw new Error(`Ollama went down during ${c.id}; nothing saved. Start it and run again.`);
    results.push(r);
    const slowest = Math.max(0, ...r.turns.map((t) => t.wallMs));
    console.log(`${r.pass ? "PASS" : "FAIL"}  ${c.id.padEnd(4)} ${c.title}  (${slowest} ms)`);
    for (const ch of r.checks.filter((x) => !x.pass))
      console.log(`        - ${ch.label}: ${ch.detail}`);
  }

  const run: EvalRun = {
    mode,
    model,
    ...(effort && { effort }),
    promptVersion: PLANNER_PROMPT_VERSION,
    ...(sha && { gitSha: sha }),
    ...(warmUp && { warmUp }),
    startedAt: startedAt.toISOString(),
    durationMs: Date.now() - startedAt.getTime(),
    options,
    cases: results,
  };

  // A partial run (--case) is printed but not saved, so the report always covers every case.
  const load = (name: string): EvalRun | undefined => {
    const path = resolve(RESULTS_DIR, `${name}.json`);
    return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as EvalRun) : undefined;
  };
  const writeReport = () =>
    writeFileSync(
      REPORT,
      renderTestCases({ live: load("live"), replay: load("replay"), unseen: load("unseen-live") }),
    );
  if (unseen) {
    mkdirSync(RESULTS_DIR, { recursive: true });
    writeFileSync(resolve(RESULTS_DIR, "unseen-live.json"), JSON.stringify(run, null, 2) + "\n");
    writeReport();
  } else if (!only && ollama) {
    mkdirSync(RESULTS_DIR, { recursive: true });
    writeFileSync(resolve(RESULTS_DIR, "live-ollama.json"), JSON.stringify(run, null, 2) + "\n");
  } else if (!only) {
    mkdirSync(RESULTS_DIR, { recursive: true });
    writeFileSync(resolve(RESULTS_DIR, `${mode}.json`), JSON.stringify(run, null, 2) + "\n");
    writeReport();
  }

  const m = metricsOf(run);
  console.log(
    `\n${mode}: ${m.cases} cases passed` +
      (mode === "live"
        ? `; p50 ${(m.latencyP50 / 1000).toFixed(1)} s, p95 ${(m.latencyP95 / 1000).toFixed(1)} s` +
          (m.totalCost !== undefined ? `; about $${m.totalCost.toFixed(2)}` : "")
        : "") +
      (only
        ? " (partial run: not saved)"
        : ollama && !unseen
          ? `\nwrote ${resolve(RESULTS_DIR, "live-ollama.json")} (not in the report)`
          : `\nwrote ${REPORT}`),
  );
  process.exitCode = results.every((r) => r.pass) ? 0 : 1;
}

main().catch((err: unknown) => {
  console.error((err as Error).message);
  process.exitCode = 2;
});
