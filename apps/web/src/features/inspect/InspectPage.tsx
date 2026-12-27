import type { TraceSummary, EvalRunSummary } from "@hariat/shared";
import { useState } from "react";
import { Brand } from "@/components/Brand";
import { listEvalRuns, listTraces, readEvalRun, readTrace } from "./api";
import { EvalRunView } from "./components/EvalRunView";
import { TraceView } from "./components/TraceView";
import { ms, when } from "./format";
import { useLoad } from "./useLoad";
import "./inspect.css";

type Tab = "traces" | "evals";

/** /traces: recent planner turns call by call, and saved eval runs case by case. */
export function InspectPage() {
  const [tab, setTab] = useState<Tab>("traces");
  const [visit, setVisit] = useState(0);
  const [picked, setPicked] = useState<Record<Tab, string | null>>({ traces: null, evals: null });

  const traces = useLoad(tab === "traces" ? `traces:${visit}` : null, listTraces);
  const evals = useLoad(tab === "evals" ? `evals:${visit}` : null, listEvalRuns);
  const list = tab === "traces" ? traces : evals;
  const pick = (id: string) => setPicked((p) => ({ ...p, [tab]: id }));

  // Until something is picked, the newest.
  const traceId = picked.traces ?? traces.data?.[0]?.traceId ?? null;
  const runId = picked.evals ?? evals.data?.[0]?.id ?? null;
  const trace = useLoad(tab === "traces" ? traceId : null, () => readTrace(traceId!));
  const run = useLoad(tab === "evals" ? runId : null, () => readEvalRun(runId!));
  const detail = tab === "traces" ? trace : run;

  return (
    <div className="inspect">
      <header className="inspect__bar">
        <a href="/" className="inspect__home" aria-label="Hariat: back to the map">
          <Brand />
        </a>
        <h1 className="inspect__title">Planner traces</h1>
        <div className="inspect__tabs" role="group" aria-label="Show">
          <button type="button" aria-pressed={tab === "traces"} onClick={() => setTab("traces")}>
            Turns
          </button>
          <button type="button" aria-pressed={tab === "evals"} onClick={() => setTab("evals")}>
            Eval runs
          </button>
        </div>
        <button type="button" className="inspect__refresh" onClick={() => setVisit((n) => n + 1)}>
          Refresh
        </button>
      </header>

      {list.error ? (
        <p className="inspect__empty">{list.error}</p>
      ) : !list.data ? (
        <p className="inspect__empty">Loading…</p>
      ) : list.data.length === 0 ? (
        <p className="inspect__empty">
          {tab === "traces"
            ? "No turns yet. Ask the planner for a trip, then refresh."
            : "No eval runs saved yet. Run “pnpm eval”, then “pnpm eval:save”."}
        </p>
      ) : (
        <main className="inspect__main">
          <ul className="inspect__list" aria-label={tab === "traces" ? "Turns" : "Eval runs"}>
            {tab === "traces"
              ? traces.data?.map((t) => (
                  <li key={t.traceId}>
                    <TraceItem t={t} on={t.traceId === traceId} onPick={() => pick(t.traceId)} />
                  </li>
                ))
              : evals.data?.map((r) => (
                  <li key={r.id}>
                    <RunItem r={r} on={r.id === runId} onPick={() => pick(r.id)} />
                  </li>
                ))}
          </ul>
          <section className="inspect__detail" aria-live="polite">
            {detail.error ? (
              <p className="inspect__empty">{detail.error}</p>
            ) : tab === "traces" ? (
              trace.data && <TraceView trace={trace.data} />
            ) : (
              run.data && <EvalRunView key={run.data.id} run={run.data} />
            )}
          </section>
        </main>
      )}
    </div>
  );
}

function TraceItem({ t, on, onPick }: { t: TraceSummary; on: boolean; onPick: () => void }) {
  return (
    <button type="button" className="inspect__item" aria-pressed={on} onClick={onPick}>
      <span className="inspect__item-title">{t.outcome}</span>
      <span>{when(t.at)}</span>
      <span>
        {t.steps} call{t.steps === 1 ? "" : "s"} · {ms(t.callMs)}
      </span>
      {t.failedSteps > 0 && <span className="inspect__bad">{t.failedSteps} failed</span>}
    </button>
  );
}

function RunItem({ r, on, onPick }: { r: EvalRunSummary; on: boolean; onPick: () => void }) {
  const failed = r.cases - r.passed;
  return (
    <button type="button" className="inspect__item" aria-pressed={on} onClick={onPick}>
      <span className="inspect__item-title">
        {r.passed} of {r.cases} passed
      </span>
      <span>{when(r.startedAt)}</span>
      <span>{r.mode === "live" ? r.model : "scripted replay"}</span>
      {failed > 0 && <span className="inspect__bad">{failed} failed</span>}
    </button>
  );
}
