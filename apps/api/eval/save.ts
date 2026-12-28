/**
 * `pnpm eval:save`: copies the saved eval runs (eval/results/*.json) into `eval_runs` and
 * `eval_events`, for the /traces page and for comparing runs with SQL. A run that's already
 * there is skipped, so it can be run after every eval.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { and, eq } from "drizzle-orm";
import type { Db } from "../src/db/client";
import { evalEvents, evalRuns } from "../src/db/schema";
import type { EvalEventJson } from "../src/inspect/store";
import { metricsOf, type EvalRun } from "./report";

/** Saves one run. Returns its id, or null if it was saved before. */
export async function saveEvalRun(db: Db, run: EvalRun): Promise<string | null> {
  const startedAt = new Date(run.startedAt);
  return db.transaction(async (tx) => {
    const [seen] = await tx
      .select({ id: evalRuns.id })
      .from(evalRuns)
      .where(
        and(
          eq(evalRuns.mode, run.mode),
          eq(evalRuns.model, run.model),
          eq(evalRuns.startedAt, startedAt),
        ),
      );
    if (seen) return null;
    const [row] = await tx
      .insert(evalRuns)
      .values({
        mode: run.mode,
        model: run.model,
        promptVersion: run.promptVersion,
        gitSha: run.gitSha ?? null,
        startedAt,
        finishedAt: new Date(startedAt.getTime() + run.durationMs),
        summary: metricsOf(run),
      })
      .returning({ id: evalRuns.id });
    await tx.insert(evalEvents).values(
      run.cases.map((c) => ({
        runId: row!.id,
        caseId: c.id,
        passed: c.pass,
        expected: {
          title: c.title,
          text: c.expected,
          outcomes: c.expectOutcome,
        } satisfies EvalEventJson["expected"],
        actual: { text: c.actual, outcome: c.finalOutcome } satisfies EvalEventJson["actual"],
        metrics: {
          capability: c.capability,
          slowestMs: Math.max(0, ...c.turns.map((t) => t.wallMs)),
          checks: c.checks.map(({ label, pass, detail }) => ({
            label,
            pass,
            ...(detail && { detail }),
          })),
        } satisfies EvalEventJson["metrics"],
      })),
    );
    return row!.id;
  });
}

const RESULTS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "results");

/** The saved runs, whichever there are. */
export function savedRuns(): { file: string; run: EvalRun }[] {
  return ["replay", "live", "live-ollama", "unseen-live"].flatMap((name) => {
    const path = resolve(RESULTS_DIR, `${name}.json`);
    if (!existsSync(path)) return [];
    return [{ file: `${name}.json`, run: JSON.parse(readFileSync(path, "utf8")) as EvalRun }];
  });
}
