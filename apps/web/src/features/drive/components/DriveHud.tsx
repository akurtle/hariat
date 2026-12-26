import { pinLetter, stopColor } from "@/features/places/pins";
import type { TripRun } from "@/features/trips/useTripRun";
import { formatDistance } from "@/lib/format";
import { driveStatus } from "../driveStatus";
import { travelProfile } from "../travel";
import type { DriveState } from "../useDrive";

/**
 * Over the map while driving: the next stop (the route has no turn-by-turn
 * steps to show instead), the 2D / 3D toggle and Recenter.
 */
export function DriveHud({ drive, run }: { drive: DriveState; run: TripRun | null }) {
  const session = drive.session;
  if (!session) return null;
  const snap = drive.snapshot;
  const status = driveStatus(session, snap, run);
  const next = status.next !== null ? session.source.stops[status.next] : undefined;
  const threeD = snap.camera === "entering-3d" || snap.camera === "driving-3d";
  const demo = session.mode === "demo";
  const trip = travelProfile(session.source.mode).trip;

  return (
    <>
      <div className="drive-hud" aria-live="polite">
        <div className="drive-hud__card">
          {status.arrived || !next ? (
            <p className="drive-hud__primary">
              You've arrived at {session.source.stops.at(-1)!.name}
            </p>
          ) : (
            <>
              <span className="drive-hud__badge" style={{ background: stopColor(status.next!) }}>
                {pinLetter(status.next!)}
              </span>
              <span className="drive-hud__text">
                <span className="drive-hud__primary">
                  {status.next === session.source.stops.length - 1 ? "Destination" : "Next stop"}:{" "}
                  {next.name}
                </span>
                <span className="drive-hud__secondary">
                  {status.toNextM !== null
                    ? `${formatDistance(status.toNextM)} along the route`
                    : status.waiting === "location"
                      ? "Finding your location…"
                      : "Working out the route…"}
                </span>
              </span>
            </>
          )}
          {demo && <span className="drive-hud__chip">Demo</span>}
        </div>
      </div>

      <div className="drive-fab">
        {snap.camera === "driving-3d" && !snap.following && (
          <button
            type="button"
            className="drive-fab__button drive-fab__button--wide"
            onClick={drive.recenter}
          >
            Recenter
          </button>
        )}
        <button
          type="button"
          className="drive-fab__button"
          aria-label={threeD ? "Switch to the 2D overview" : `Switch to the 3D ${trip} view`}
          onClick={threeD ? drive.exit2d : drive.enter3d}
        >
          {threeD ? "2D" : "3D"}
        </button>
      </div>
    </>
  );
}
