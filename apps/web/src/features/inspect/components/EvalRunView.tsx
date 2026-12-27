import type { EvalRunDetail } from "@hariat/shared";
import { ms, when } from "../format";

/** One eval run: every case, failures first and open. */
export function EvalRunView({ run }: { run: EvalRunDetail }) {
  return (
    <>
      <h2>
        {run.passed} of {run.cases} passed <small>{when(run.startedAt)}</small>
      </h2>
      <dl className="inspect__facts">
        <div>
          <dt>Model</dt>
          <dd>{run.mode === "live" ? run.model : "scripted replay"}</dd>
        </div>
        <div>
          <dt>Prompt</dt>
          <dd>{run.promptVersion ?? "–"}</dd>
        </div>
        <div>
          <dt>Commit</dt>
          <dd>{run.gitSha ?? "not recorded"}</dd>
        </div>
      </dl>
      <ul className="inspect__cases">
        {run.results.map((c) => (
          <li key={c.caseId}>
            <details open={!c.passed}>
              <summary>
                <span className={c.passed ? "inspect__good" : "inspect__bad"}>
                  {c.passed ? "Pass" : "Fail"}
                </span>
                <span>
                  {c.caseId} · {c.title}
                </span>
                <span className="inspect__slowest">{ms(c.slowestMs)}</span>
              </summary>
              <p>
                <strong>Expected:</strong> {c.expected}
              </p>
              <p>
                <strong>Got:</strong> {c.actual}
              </p>
              <ul className="inspect__checks">
                {c.checks.map((k) => (
                  <li key={k.label}>
                    <span className={k.pass ? "inspect__good" : "inspect__bad"}>
                      {k.pass ? "Pass" : "Fail"}
                    </span>{" "}
                    {k.label}
                    {k.detail && `: ${k.detail}`}
                  </li>
                ))}
              </ul>
            </details>
          </li>
        ))}
      </ul>
    </>
  );
}
