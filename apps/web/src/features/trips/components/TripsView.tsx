import type { LatLng } from "@hariat/shared";
import type { TripRun } from "../useTripRun";
import type { TripsState } from "../useTrips";
import { TripDetail } from "./TripDetail";
import { TripList } from "./TripList";
import { TripMode } from "./TripMode";
import "../trips.css";

interface Props {
  trips: TripsState;
  run: TripRun;
  position: LatLng | null;
  /** Starts following the position; call from the click, so the browser can ask. */
  onStartInApp: () => void;
  /** Stops following the position (trip finished or trip mode left). */
  onStopFollowing: () => void;
  /** Opens the running trip in the 3D Drive tab. */
  onDrive3d?: () => void;
}

/** Saved trips: the list, one trip, or a trip in progress. */
export function TripsView({
  trips,
  run,
  position,
  onStartInApp,
  onStopFollowing,
  onDrive3d,
}: Props) {
  if (trips.screen === "running" && trips.trip) {
    return (
      <TripMode
        trip={trips.trip}
        run={run}
        hasPosition={position !== null}
        busy={trips.busy}
        error={trips.tripError}
        onFinish={() => {
          onStopFollowing();
          void trips.finish();
        }}
        onLeave={() => {
          onStopFollowing();
          trips.leaveTripMode();
        }}
        {...(onDrive3d && { onDrive3d })}
      />
    );
  }
  if (trips.screen === "detail") {
    return <TripDetail trips={trips} onStartInApp={onStartInApp} />;
  }
  return <TripList trips={trips} />;
}
