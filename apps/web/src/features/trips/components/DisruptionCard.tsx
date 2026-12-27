import type { SavedTrip } from "@hariat/shared";
import { clockTime } from "@/lib/format";
import {
  adviceOf,
  deadlineChange,
  SOURCE_BADGE,
  titleOf,
  whereOf,
  type ShownAlert,
} from "../disruptions";
import type { TripRun } from "../useTripRun";

interface Props {
  shown: ShownAlert;
  trip: SavedTrip;
  run: TripRun;
  busy: boolean;
  onUse: (shown: ShownAlert) => void;
}

/** Something ahead that matters: what, who says so, what it changes, and what to do. */
export function DisruptionCard({ shown, trip, run, busy, onUse }: Props) {
  const { alert } = shown;
  const stopName = trip.stops[shown.stop]?.name ?? "the next stop";
  const way = alert.reroute;
  const eta = way ? run.etaOf(way.route, shown.at) : null;
  const deadline = way ? deadlineChange(run.etaOf(shown.route, shown.at), eta) : null;
  return (
    <section className="disruption" role="alert" aria-label={titleOf(alert, stopName)}>
      <p className={`disruption__source disruption__source--${alert.source.toLowerCase()}`}>
        {SOURCE_BADGE[alert.source]}
      </p>
      <h3 className="disruption__title">{titleOf(alert, stopName)}</h3>
      <p className="disruption__text">{whereOf(alert, stopName)}</p>
      {alert.description && <q className="disruption__quote">{alert.description}</q>}
      <p className="disruption__text">{adviceOf(shown)}</p>
      {eta && (
        <p className="disruption__text">
          Likely arrival{" "}
          <strong>
            {clockTime(eta.p10)} to {clockTime(eta.p90)}
          </strong>{" "}
          (prototype range).
        </p>
      )}
      {deadline && (
        <p className={`disruption__text${deadline.worse ? " disruption__text--worse" : ""}`}>
          {deadline.text}
        </p>
      )}
      <div className="disruption__actions">
        {way && (
          <button
            type="button"
            className="primary-button"
            disabled={busy}
            onClick={() => onUse(shown)}
          >
            Use this route
          </button>
        )}
        {alert.outcome === "unavailable" && (
          <button
            type="button"
            className="secondary-button"
            onClick={() => run.checkAgain(alert.id)}
          >
            Look again
          </button>
        )}
        <button type="button" className="text-button" onClick={() => run.dismiss(alert.id)}>
          {way ? "Keep my route" : "OK"}
        </button>
      </div>
    </section>
  );
}
