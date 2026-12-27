import type { TraceDetail } from "@hariat/shared";
import { barWidths, ms, tokens, when } from "../format";

/** One turn: its totals, then every model and tool call with how long it took. */
export function TraceView({ trace }: { trace: TraceDetail }) {
  const widths = barWidths(trace.calls);
  const check = trace.replyCheck;
  return (
    <>
      <h2>
        {trace.outcome} <small>{when(trace.at)}</small>
      </h2>
      <dl className="inspect__facts">
        <div>
          <dt>Model</dt>
          <dd>{trace.model ?? "none"}</dd>
        </div>
        <div>
          <dt>Prompt</dt>
          <dd>{trace.promptVersion ?? "–"}</dd>
        </div>
        <div>
          <dt>Time in calls</dt>
          <dd>{ms(trace.callMs)}</dd>
        </div>
        <div>
          <dt>Tokens in / out</dt>
          <dd>
            {tokens(trace.tokensIn)} / {tokens(trace.tokensOut)}
          </dd>
        </div>
        <div>
          <dt>Numbers in the reply</dt>
          <dd>
            {check
              ? `${check.numbers} checked, ${check.ungrounded} unbacked${check.replaced ? ": reply replaced" : ""}`
              : "not checked"}
          </dd>
        </div>
      </dl>
      <div className="inspect__scroll">
        <table className="inspect__table">
          <thead>
            <tr>
              <th scope="col">Call</th>
              <th scope="col">Result</th>
              <th scope="col">Tokens in / out</th>
              <th scope="col">From cache</th>
              <th scope="col" className="inspect__time">
                Time
              </th>
            </tr>
          </thead>
          <tbody>
            {trace.calls.map((c, i) => (
              <tr key={c.step}>
                <td>
                  {c.step + 1}. {c.name}
                </td>
                <td className={c.ok ? undefined : "inspect__bad"}>
                  {c.ok ? "ok" : `failed: ${c.errorCode ?? "error"}`}
                  {(c.attempts ?? 1) > 1 && ` after ${c.attempts} tries`}
                </td>
                <td>
                  {c.tokensIn === null ? "" : `${tokens(c.tokensIn)} / ${tokens(c.tokensOut ?? 0)}`}
                </td>
                <td>{c.cacheReadTokens === null ? "" : tokens(c.cacheReadTokens)}</td>
                <td className="inspect__time">
                  <span className="inspect__bar-row">
                    <progress max={100} value={widths[i]} aria-hidden="true" />
                    {ms(c.latencyMs)}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="inspect__note">
        Traces hold names, counts and timings only: no messages, places or accounts. Tools called
        together ran side by side, so the traveller waited less than the times added up.
      </p>
    </>
  );
}
