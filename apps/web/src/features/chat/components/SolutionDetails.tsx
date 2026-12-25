import type { ConstraintCheck, OpeningStatus, TripSolution } from "@hariat/shared";

/** "4:52 PM" on this device's clock: the planner read times with the same offset. */
export const clockTime = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }).toLowerCase();

export const OPENING_LABEL: Record<OpeningStatus, string | null> = {
  open: "open",
  opens_later: null, // shown as the wait
  closed: "closed when you arrive",
  closes_during_visit: "closes during your visit",
  unknown: "no opening hours",
};

const STATUS_MARK: Record<ConstraintCheck["status"], string> = {
  met: "✓",
  missed: "✕",
  unknown: "?",
};
const STATUS_TEXT: Record<ConstraintCheck["status"], string> = {
  met: "met",
  missed: "not met",
  unknown: "couldn't check",
};

/**
 * What the solver decided and why. Every sentence and number comes from the
 * server's solver, never the model.
 */
export function SolutionDetails({ solution }: { solution: TripSolution }) {
  return (
    <div className="solution">
      {solution.checks.length > 0 && (
        <ul className="checks" aria-label="Your constraints">
          {solution.checks.map((c) => (
            <li key={c.label} className={`check check--${c.status}`}>
              <span className="check__mark" aria-hidden="true">
                {STATUS_MARK[c.status]}
              </span>
              <span className="check__text">
                <span className="check__label">{c.label}</span>{" "}
                <span className={`check__strength check__strength--${c.strength}`}>
                  {c.strength === "must" ? "must" : "prefer"}
                </span>
                <span className="visually-hidden">: {STATUS_TEXT[c.status]}.</span>
                <span className="check__detail">{c.detail}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {solution.skipped.length > 0 && (
        <p className="solution__skipped">Left out: {solution.skipped.join(", ")}</p>
      )}
      <details className="solution__why">
        <summary>Why this route</summary>
        <ul>
          {solution.reasons.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      </details>
    </div>
  );
}
