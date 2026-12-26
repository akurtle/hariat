import type { LatLng, Route } from "@hariat/shared";
import { useState } from "react";
import { config } from "@/config/env";
import { DirectionsView } from "@/features/directions/components/DirectionsView";
import type { DirectionsState } from "@/features/directions/useDirections";
import { pinLetter, stopColor } from "@/features/places/pins";
import type { TripRun } from "@/features/trips/useTripRun";
import { formatArrival, formatDistance, formatDuration } from "@/lib/format";
import { driveStatus } from "../driveStatus";
import { travelProfile } from "../travel";
import type { DriveMode, DriveState } from "../useDrive";
import "../drive.css";

interface Props {
  drive: DriveState;
  directions: DirectionsState;
  getNear: () => LatLng | undefined;
  userLocation: LatLng | null;
  locate: () => Promise<LatLng | null>;
  /** A saved trip running in the Trips tab, which can be driven in 3D. */
  runningTrip: { title: string; route: Route | null } | null;
  /** The trip run behind a live drive (GPS, stops reached, re-routes). */
  run: TripRun | null;
  onStart: (source: "directions" | "trip", mode: DriveMode) => void;
  onEnd: () => void;
}

/** The 3D Drive tab: plan a route (the Directions form), start, then drive. */
export function DriveView(props: Props) {
  const { drive, directions, runningTrip } = props;
  const [mode, setMode] = useState<DriveMode>("demo");

  if (drive.session) return <DriveRun {...props} />;
  const travel = directions.route ? travelProfile(directions.route.mode) : null;

  return (
    <div className="drive">
      {runningTrip && (
        <section className="drive-card drive-card--trip" aria-label="Trip in progress">
          <p className="drive-card__label">Trip in progress</p>
          <p className="drive-card__title">{runningTrip.title}</p>
          <button
            type="button"
            className="primary-button drive-start"
            disabled={!runningTrip.route}
            onClick={() => props.onStart("trip", "live")}
          >
            {runningTrip.route ? "Follow it in 3D" : "Waiting for the route from here…"}
          </button>
        </section>
      )}
      <DirectionsView
        directions={directions}
        getNear={props.getNear}
        userLocation={props.userLocation}
        locate={props.locate}
        footer={
          travel ? (
            <section className="drive-card" aria-label="Start a 3D drive">
              <fieldset className="drive-toggle">
                <legend className="visually-hidden">How the {travel.noun} moves</legend>
                {(
                  [
                    ["demo", `Demo ${travel.trip}`],
                    ["live", "Live GPS"],
                  ] as const
                ).map(([m, label]) => (
                  <label key={m} className={`drive-toggle__option${mode === m ? " is-on" : ""}`}>
                    <input
                      type="radio"
                      name="drive-mode"
                      checked={mode === m}
                      onChange={() => setMode(m)}
                    />
                    {label}
                  </label>
                ))}
              </fieldset>
              <p className="drive-card__hint">
                {mode === "demo"
                  ? `Simulated: a ${travel.noun} ${travel.verb} Google's route by itself. No location is used.`
                  : "Follows your device's location along the route, re-routing if you leave it."}
              </p>
              <button
                type="button"
                className="primary-button drive-start"
                onClick={() => props.onStart("directions", mode)}
              >
                Start trip in 3D
              </button>
            </section>
          ) : (
            <p className="drive-card__hint">Get a route, then start a 3D drive along it.</p>
          )
        }
      />
    </div>
  );
}

/** A drive in progress: where to, how far, when, and the controls. */
function DriveRun({ drive, run, onEnd }: Props) {
  const session = drive.session!;
  const snap = drive.snapshot;
  const status = driveStatus(session, snap, run);
  const { stops, title } = session.source;
  const destination = stops.at(-1)!;
  const demo = session.mode === "demo";
  const threeD = snap.camera === "entering-3d" || snap.camera === "driving-3d";
  const travel = travelProfile(session.source.mode);

  return (
    <div className="drive">
      <section className="drive-run" aria-label={`3D ${travel.trip}: ${title}`}>
        <p className="drive-run__label">
          <span className={`drive-run__dot${demo ? " drive-run__dot--demo" : ""}`} />
          {demo ? `Demo ${travel.trip} · simulated position` : "Live · your location"}
        </p>

        <div className="drive-run__numbers">
          {status.arrived ? (
            <strong className="drive-run__big">Arrived</strong>
          ) : status.arrival ? (
            <>
              <strong className="drive-run__big">
                {formatArrival(status.arrival.seconds, status.arrival.from)}
              </strong>
              <span className="drive-run__unit">arrival</span>
            </>
          ) : status.remainingEstimateS !== null ? (
            <>
              <strong className="drive-run__big">
                ≈ {formatDuration(status.remainingEstimateS)}
              </strong>
              <span className="drive-run__unit">left at real speed</span>
            </>
          ) : (
            <strong className="drive-run__big drive-run__big--muted">
              {status.waiting === "location" ? "Finding you…" : "Routing…"}
            </strong>
          )}
          {status.leftM !== null && !status.arrived && (
            <span className="drive-run__left">{formatDistance(status.leftM)} left</span>
          )}
        </div>
        <p className="drive-run__to">
          To <strong>{destination.name}</strong>
          {demo && " · times prorated from Google's, an estimate"}
        </p>

        {!demo && run?.offRoute && !run.routeError && (
          <p className="notice">You're off the route. Finding a new one from here…</p>
        )}
        {!demo && run?.routeError && <p className="notice">{run.routeError}</p>}
        {snap.offLine && !run?.offRoute && (
          <p className="notice">GPS puts you off the route line; the view follows your fix.</p>
        )}

        {demo && (
          <div className="drive-run__demo" role="group" aria-label="Demo playback">
            {snap.playing ? (
              <button type="button" className="secondary-button" onClick={drive.pause}>
                Pause
              </button>
            ) : (
              <button type="button" className="secondary-button" onClick={drive.play}>
                {snap.arrived ? "Replay" : "Play"}
              </button>
            )}
            <button type="button" className="text-button" onClick={drive.restart}>
              Restart
            </button>
            <span className="drive-run__speeds" role="radiogroup" aria-label="Demo speed">
              {config.drive.demoSpeeds.map((f) => (
                <button
                  key={f}
                  type="button"
                  role="radio"
                  aria-checked={snap.speedFactor === f}
                  className={`drive-chip${snap.speedFactor === f ? " is-on" : ""}`}
                  onClick={() => drive.setSpeed(f)}
                >
                  {f}×
                </button>
              ))}
            </span>
          </div>
        )}

        <div className="drive-run__view" role="group" aria-label="View">
          <span className="drive-toggle drive-toggle--compact">
            <button
              type="button"
              className={`drive-toggle__option${!threeD ? " is-on" : ""}`}
              aria-pressed={!threeD}
              onClick={drive.exit2d}
            >
              2D overview
            </button>
            <button
              type="button"
              className={`drive-toggle__option${threeD ? " is-on" : ""}`}
              aria-pressed={threeD}
              onClick={drive.enter3d}
            >
              3D {travel.trip}
            </button>
          </span>
          {snap.camera === "driving-3d" && !snap.following && (
            <button type="button" className="text-button" onClick={drive.recenter}>
              Recenter
            </button>
          )}
        </div>

        <ol className="trip-mode__stops drive-run__stops">
          {stops.map((s, i) => {
            const done = status.next === null || i < status.next;
            return (
              <li
                key={i}
                className={`trip-mode__stop${done ? " trip-mode__stop--done" : ""}${i === status.next ? " trip-mode__stop--next" : ""}`}
              >
                <span
                  className="result__badge drive-run__badge"
                  style={{ background: stopColor(i) }}
                >
                  {pinLetter(i)}
                </span>
                <span>{s.name}</span>
                <span className="visually-hidden">
                  {done ? " (passed)" : i === status.next ? " (next)" : ""}
                </span>
              </li>
            );
          })}
        </ol>

        {snap.buildings === "unavailable" && (
          <p className="drive-card__hint">
            This map's tiles have no building heights here, so buildings stay flat.
          </p>
        )}
        <p className="source">
          <span className="source__dot source__dot--route" />
          Route from Google Routes. It has no turn-by-turn steps, so the banner shows the next stop.
        </p>

        <button type="button" className="text-button drive-run__end" onClick={onEnd}>
          End trip
        </button>
      </section>
    </div>
  );
}
