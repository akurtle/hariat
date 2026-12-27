import { driversText, ETA_LABEL, type EtaForecast } from "@hariat/shared";
import { clockTime } from "@/lib/format";
import "./eta.css";

const DEADLINE = {
  on_track: "On track for your deadline",
  at_risk: "Your deadline is at risk",
  unlikely: "You're unlikely to make your deadline",
} as const;

/**
 * When the trip is likely to end: a range, how sure it is, and what makes it wide. The spread
 * is a prototype fitted on simulated trips, and it always says so.
 */
export function EtaRange({
  eta,
  legEnds,
}: {
  eta: EtaForecast | null | undefined;
  /** The name of the stop each leg ends at. */
  legEnds: string[];
}) {
  if (!eta) return null;
  const from = clockTime(eta.p10);
  const to = clockTime(eta.p90);
  const why = driversText(eta, legEnds);
  return (
    <div className="eta">
      <p className="eta__range">
        Likely arrival <strong>{from === to ? `about ${from}` : `${from} to ${to}`}</strong>{" "}
        <span className={`eta__confidence eta__confidence--${eta.confidence}`}>
          {eta.confidence} confidence
        </span>
      </p>
      {eta.deadline && (
        <p className={`eta__deadline eta__deadline--${eta.deadline}`}>{DEADLINE[eta.deadline]}.</p>
      )}
      {why && <p className="eta__why">Main uncertainty: {why}.</p>}
      <p className="eta__model">{ETA_LABEL}</p>
    </div>
  );
}
