import type {
  EvalCaseRow,
  EvalRunDetail,
  EvalRunSummary,
  TraceDetail,
  TraceStep,
  TraceSummary,
} from "@hariat/shared";
import { asc, desc, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { agentTraces, evalEvents, evalRuns } from "../db/schema";

/** Reads traces and eval runs for the /traces page (DECISIONS 20). Nothing here writes. */
export interface InspectStore {
  /** Newest first. */
  traces(): Promise<TraceSummary[]>;
  trace(traceId: string): Promise<TraceDetail | null>;
  evalRuns(): Promise<EvalRunSummary[]>;
  evalRun(id: string): Promise<EvalRunDetail | null>;
}

/** What eval/save.ts writes to `eval_events.expected`, `.actual` and `.metrics`. */
export interface EvalEventJson {
  expected: { title: string; text: string; outcomes: string[] };
  actual: { text: string; outcome: string };
  metrics: { capability: string; slowestMs: number; checks: EvalCaseRow["checks"] };
}

type Row = typeof agentTraces.$inferSelect;
type Args = {
  attempts?: number | null;
  turnOutcome?: string;
  cacheReadTokens?: number;
  replyCheck?: TraceDetail["replyCheck"];
} | null;

const LIST_LIMIT = 50;
const sum = (rows: Row[], f: (r: Row) => number | null) =>
  rows.reduce((n, r) => n + (f(r) ?? 0), 0);

/** One turn from its rows, in step order. */
export function summaryOf(rows: Row[]): TraceSummary {
  const first = rows[0]!;
  const planner = first.kind.startsWith("planner");
  return {
    traceId: first.traceId,
    at: first.createdAt.toISOString(),
    kind: planner ? "planner" : "chat",
    outcome: (planner && (first.argsRedacted as Args)?.turnOutcome) || first.outcome,
    steps: rows.length,
    failedSteps: rows.filter((r) => r.outcome === "error").length,
    callMs: sum(rows, (r) => r.latencyMs),
    tokensIn: sum(rows, (r) => r.tokensIn),
    tokensOut: sum(rows, (r) => r.tokensOut),
    model: rows.find((r) => r.model)?.model ?? null,
    promptVersion: first.promptVersion,
  };
}

function stepOf(r: Row): TraceStep {
  const args = r.argsRedacted as Args;
  return {
    step: r.step,
    name: r.toolName ?? "model",
    ok: r.outcome !== "error",
    errorCode: r.errorCode,
    latencyMs: r.latencyMs,
    attempts: args?.attempts ?? null,
    tokensIn: r.tokensIn,
    tokensOut: r.tokensOut,
    cacheReadTokens: args?.cacheReadTokens ?? null,
  };
}

export function createDbInspectStore(db: Db): InspectStore {
  /** The events are counted in the database: a list doesn't need every case's text. */
  const runs = () =>
    db
      .select({
        id: evalRuns.id,
        mode: evalRuns.mode,
        model: evalRuns.model,
        promptVersion: evalRuns.promptVersion,
        gitSha: evalRuns.gitSha,
        startedAt: evalRuns.startedAt,
        cases: sql<number>`count(${evalEvents.id})::int`,
        passed: sql<number>`(count(*) filter (where ${evalEvents.passed}))::int`,
      })
      .from(evalRuns)
      .leftJoin(evalEvents, eq(evalEvents.runId, evalRuns.id))
      .groupBy(evalRuns.id);

  return {
    async traces() {
      const recent = db
        .select({ id: agentTraces.traceId, at: sql`max(${agentTraces.createdAt})`.as("at") })
        .from(agentTraces)
        .groupBy(agentTraces.traceId)
        .orderBy(desc(sql`at`))
        .limit(LIST_LIMIT)
        .as("recent");
      const rows = await db
        .select({ trace: agentTraces })
        .from(agentTraces)
        .innerJoin(recent, eq(recent.id, agentTraces.traceId))
        .orderBy(asc(agentTraces.step));
      const byTrace = new Map<string, Row[]>();
      for (const { trace } of rows) {
        byTrace.set(trace.traceId, [...(byTrace.get(trace.traceId) ?? []), trace]);
      }
      return [...byTrace.values()].map(summaryOf).sort((a, b) => b.at.localeCompare(a.at));
    },

    async trace(traceId) {
      const rows = await db
        .select()
        .from(agentTraces)
        .where(eq(agentTraces.traceId, traceId))
        .orderBy(asc(agentTraces.step));
      if (rows.length === 0) return null;
      const check = rows.map((r) => (r.argsRedacted as Args)?.replyCheck).find(Boolean);
      return { ...summaryOf(rows), calls: rows.map(stepOf), replyCheck: check ?? null };
    },

    async evalRuns() {
      const rows = await runs().orderBy(desc(evalRuns.startedAt)).limit(LIST_LIMIT);
      return rows.map((r) => ({ ...r, startedAt: r.startedAt.toISOString() }));
    },

    async evalRun(id) {
      const [run] = await runs().where(eq(evalRuns.id, id));
      if (!run) return null;
      const events = await db.select().from(evalEvents).where(eq(evalEvents.runId, id));
      const results = events.map((e): EvalCaseRow => {
        const { expected, actual, metrics } = e as unknown as EvalEventJson;
        return {
          caseId: e.caseId,
          title: expected.title,
          passed: e.passed,
          expected: expected.text,
          actual: actual.text,
          checks: metrics.checks,
          slowestMs: metrics.slowestMs,
        };
      });
      // Failures first, then A1, A2 … A10 in counting order.
      results.sort(
        (a, b) =>
          Number(a.passed) - Number(b.passed) ||
          a.caseId.localeCompare(b.caseId, "en", { numeric: true }),
      );
      return { ...run, startedAt: run.startedAt.toISOString(), results };
    },
  };
}
