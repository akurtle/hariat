import type { LocationStatus } from "../useLocation";

import "../location.css";

const LABELS: Record<LocationStatus, string> = {
  idle: "Show my location",
  locating: "Finding your location…",
  located: "Show my location again",
  error: "Try finding my location again",
};

/** Map control that asks for location only when tapped. */
export function LocateButton({ status, onClick }: { status: LocationStatus; onClick: () => void }) {
  return (
    <button
      type="button"
      className={`locate locate--${status}`}
      onClick={onClick}
      disabled={status === "locating"}
      aria-label={LABELS[status]}
      title={LABELS[status]}
    >
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <circle cx="10" cy="10" r="3.2" />
        <path d="M10 1.5v3M10 15.5v3M1.5 10h3M15.5 10h3" />
        <circle cx="10" cy="10" r="6" />
      </svg>
    </button>
  );
}
