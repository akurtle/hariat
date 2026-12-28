import type { SavedTrip } from "@hariat/shared";
import { pinLetter, stopColor } from "@/features/places/pins";
import { EtaRange } from "@/features/eta/EtaRange";
import { formatDistance, formatDuration } from "@/lib/format";
import type { ReactNode } from "react";
import type { ShownAlert } from "../disruptions";
import type { TripRun } from "../useTripRun";
import { DisruptionCard } from "./DisruptionCard";
import { GpsStatus, type Gps } from "./GpsStatus";

interface Props {
  trip: SavedTrip;
  run: TripRun;
  hasPosition: boolean;
  gps: Gps;
  busy: boolean;
  error: string | null;
  onFinish: () => void;
  /** Back to the saved trip. A trip that isn't saved can only be ended. */
  onLeave?: () => void;
  onUseReroute: (shown: ShownAlert) => void;
  /** Opens the planner to add, skip or swap a stop (saved trips). */
  onChange?: () => void;
  /** Demo tools, when they're turned on. */
  tools?: ReactNode;
}

/** A trip in progress: the next stop, time and distance left, and the stops ticked off. */
export function TripMode({
  trip,
  run,
  hasPosition,
  gps,
  busy,
  error,
  onFinish,
  onLeave,
  onUseReroute,
  onChange,
  tools,
}: Props) {
  const { progress, next, finished, route, remaining, routeError, offRoute } = run;
  const reached = progress?.reached ?? 0;
  const nextStop = next !== null ? trip.stops[next] : undefined;
  // Estimated time still to spend at stops not yet reached (the destination has none).
  const dwellLeft = trip.stops
    .slice(reached + 1, -1)
    .reduce((n, s) => n + (s.dwellMinutes ?? 0), 0);

  return (
    <div className="trips">
      {run.alerts.map((shown) => (
        <DisruptionCard
          key={shown.alert.id}
          shown={shown}
          trip={trip}
          run={run}
          busy={busy}
          onUse={onUseReroute}
        />
      ))}
      <section className="trip-mode" aria-label={`Trip in progress: ${trip.title}`}>
        <p className="trip-mode__label">Trip in progress · {trip.title}</p>

        {/* Only this is read out: the numbers below change with every GPS fix. */}
        <div aria-live="polite">
          {finished ? (
            <h2 className="trip-mode__next">You've arrived at {trip.stops.at(-1)!.name}.</h2>
          ) : (
            <h2 className="trip-mode__next">
              <span className="result__badge" style={{ background: stopColor(next!) }}>
                {pinLetter(next!)}
              </span>
              Next: {nextStop!.name}
            </h2>
          )}
        </div>

        {finished ? (
          <button type="button" className="primary-button" disabled={busy} onClick={onFinish}>
            {busy ? "Saving…" : "Finish trip"}
          </button>
        ) : (
          <>
            {(hasPosition || !gps.problem) && (
              <p className="trip-mode__numbers">
                {!hasPosition
                  ? "Finding your location…"
                  : remaining
                    ? `${formatDistance(remaining.nextMeters)} · ${formatDuration(remaining.nextSeconds)} away`
                    : "Working out the route from here…"}
              </p>
            )}
            <GpsStatus gps={gps} hasPosition={hasPosition} />
            {route && remaining && route.legs.length > 1 && (
              <p className="trip-mode__rest">
                Destination in {formatDuration(remaining.totalSeconds + dwellLeft * 60)}
                {dwellLeft > 0 && ` (including about ${dwellLeft} min at stops)`} ·{" "}
                {formatDistance(remaining.totalMeters)}
              </p>
            )}
            <EtaRange eta={run.eta} legEnds={trip.stops.slice(next!).map((s) => s.name)} />
            {offRoute && !routeError && (
              <p className="notice">You're off the route. Finding a new one from here…</p>
            )}
            {run.unchecked && (
              <p className="notice">Couldn't check for closures and other disruptions.</p>
            )}
            {routeError && <p className="notice">{routeError}</p>}
            <div className="trip-mode__actions">
              {onChange && (
                <button
                  type="button"
                  className="secondary-button"
                  disabled={!hasPosition}
                  onClick={onChange}
                >
                  Change trip
                </button>
              )}
              <button type="button" className="secondary-button" disabled={busy} onClick={onFinish}>
                End trip
              </button>
            </div>
            <button
              type="button"
              className="link-button trip-mode__mark-here"
              onClick={run.markHere}
            >
              Not detected? Mark {pinLetter(next!)} as reached
            </button>
          </>
        )}
        {error && <p className="notice notice--error">{error}</p>}

        <ol className="trip-mode__stops">
          {trip.stops.map((s, i) => (
            <li
              key={i}
              className={`trip-mode__stop${i <= reached ? " trip-mode__stop--done" : ""}${i === next ? " trip-mode__stop--next" : ""}`}
            >
              <span className="trip-mode__mark" aria-hidden="true">
                {i <= reached ? "✓" : "○"}
              </span>
              <span>{s.name}</span>
              <span className="visually-hidden">
                {i <= reached ? " (reached)" : i === next ? " (next)" : ""}
              </span>
            </li>
          ))}
        </ol>

        {tools}
        {onLeave && (
          <button type="button" className="link-button" onClick={onLeave}>
            Back to the trip
          </button>
        )}
      </section>
    </div>
  );
}
