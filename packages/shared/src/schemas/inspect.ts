/**
 * What the /traces page reads (DECISIONS 55): planner turns as they were traced, and eval
 * runs saved with `pnpm eval:save`. Traces hold no text, places or user, so neither does this.
 */

export interface TraceSummary {
  traceId: string;
  at: string;
  /** A planner turn, or one message to the older /api/chat. */
  kind: "planner" | "chat";
  /** How the turn ended: "proposal", "clarification", "fallback"… */
  outcome: string;
  steps: number;
  failedSteps: number;
  /** All calls added up. Tools run side by side, so the traveller waited less than this. */
  callMs: number;
  tokensIn: number;
  tokensOut: number;
  model: string | null;
  promptVersion: string | null;
}

export interface TraceStep {
  step: number;
  /** "model", or the tool's name. */
  name: string;
  ok: boolean;
  errorCode: string | null;
  latencyMs: number | null;
  attempts: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
  cacheReadTokens: number | null;
}

export interface TraceDetail extends TraceSummary {
  calls: TraceStep[];
  /** The number check on the reply: counts only. Null when there was no reply to check. */
  replyCheck: { numbers: number; ungrounded: number; replaced: boolean } | null;
}

export interface EvalRunSummary {
  id: string;
  mode: string;
  model: string | null;
  promptVersion: string | null;
  gitSha: string | null;
  startedAt: string;
  cases: number;
  passed: number;
}

export interface EvalCaseRow {
  caseId: string;
  title: string;
  passed: boolean;
  expected: string;
  actual: string;
  checks: { label: string; pass: boolean; detail?: string }[];
  /** The slowest turn, in milliseconds. */
  slowestMs: number;
}

export interface EvalRunDetail extends EvalRunSummary {
  results: EvalCaseRow[];
}
