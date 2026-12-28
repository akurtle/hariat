import type { EvalRunDetail, EvalRunSummary, TraceDetail, TraceSummary } from "@hariat/shared";
import { config } from "@/config/env";
import { requestJson } from "@/lib/http";

const get = <T>(path: string) =>
  requestJson<T>("GET", `/api/inspect/${path}`, undefined, {
    timeoutMs: config.trips.timeoutMs,
    service: "the trace viewer",
  });

export const listTraces = () => get<TraceSummary[]>("traces");
export const readTrace = (id: string) => get<TraceDetail>(`traces/${id}`);
export const listEvalRuns = () => get<EvalRunSummary[]>("evals");
export const readEvalRun = (id: string) => get<EvalRunDetail>(`evals/${id}`);
