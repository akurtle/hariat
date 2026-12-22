import type { PlanView } from "@hariat/shared";

const ROLE: Record<PlanView["slots"][number]["role"], string> = {
  origin: "From",
  stop: "Stop",
  destination: "To",
};

const MODE: Record<PlanView["mode"], string> = { drive: "Drive", walk: "Walk", bicycle: "Cycle" };

const kindLabel = (kind: string) =>
  kind === "pickup_dropoff" ? "pick-up or drop-off" : kind.replace(/_/g, " ");

/** Leaves out a detail that only repeats what was searched for ("pharmacy · pharmacy"). */
const differs = (a: string | null | undefined, b: string | null) =>
  !!a && a.trim().toLowerCase() !== (b ?? "").trim().toLowerCase();

/**
 * "What I understood": the typed plan the planner wrote before looking anything
 * up, and how far each slot has got. Collapsed once a trip is proposed, since
 * the proposal card then shows the same stops in full.
 */
export function PlanSummary({ plan, collapsed }: { plan: PlanView; collapsed: boolean }) {
  return (
    <details className="plan" open={!collapsed}>
      <summary>
        What I understood{plan.version > 1 ? ` (revised ${plan.version - 1}×)` : ""}:{" "}
        <span className="plan__summary">{plan.summary}</span>
      </summary>
      <ol className="plan__slots">
        {plan.slots.map((s) => (
          <li key={s.slot} className={`plan__slot plan__slot--${s.status}`}>
            <span className="plan__mark" aria-hidden="true">
              {s.status === "pending" ? "○" : "✓"}
            </span>
            <span className="plan__role">{ROLE[s.role]}</span>
            <span className="plan__what">
              {s.source === "here" ? "Your location" : s.query}
              {s.kind && differs(kindLabel(s.kind), s.query) && (
                <span className="plan__kind"> · {kindLabel(s.kind)}</span>
              )}
              {s.source !== "here" && differs(s.place, s.query) && (
                <span className="plan__place"> → {s.place}</span>
              )}
              <span className="visually-hidden">
                {s.status === "pending" ? " (not found yet)" : " (found)"}
              </span>
            </span>
          </li>
        ))}
      </ol>
      <p className="plan__mode">{MODE[plan.mode]}</p>
    </details>
  );
}
