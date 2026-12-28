import type { LatLng } from "@hariat/shared";
import { config } from "@/config/env";
import type { SimulatedDrive } from "../useSimulatedDrive";
import type { TripRun } from "../useTripRun";
import { isUnsaved } from "../unsaved";
import type { TripsState } from "../useTrips";
import { DemoTools } from "./DemoTools";
import type { Gps } from "./GpsStatus";
import { TripDetail } from "./TripDetail";
import { TripList } from "./TripList";
import { TripMode } from "./TripMode";
import "../trips.css";

interface Props {
  trips: TripsState;
  run: TripRun;
  position: LatLng | null;
  gps: Gps;
  /** Starts following the position; call from the click, so the browser can ask. */
  onStartInApp: () => void;
  /** Stops following the position (trip finished or trip mode left). */
  onStopFollowing: () => void;
  drive: SimulatedDrive;
  /** Opens the planner on the trip in progress. */
  onChangeTrip: () => void;
}

/** Saved trips: the list, one trip, or a trip in progress. */
export function TripsView({
  trips,
  run,
  position,
  gps,
  onStartInApp,
  onStopFollowing,
  drive,
  onChangeTrip,
}: Props) {
  if (trips.screen === "running" && trips.trip) {
    const saved = !isUnsaved(trips.trip);
    return (
      <TripMode
        trip={trips.trip}
        run={run}
        hasPosition={position !== null}
        gps={gps}
        busy={trips.busy}
        error={trips.tripError}
        onFinish={() => {
          onStopFollowing();
          void trips.finish();
        }}
        onLeave={
          saved
            ? () => {
                onStopFollowing();
                trips.leaveTripMode();
              }
            : undefined
        }
        onChange={saved ? onChangeTrip : undefined}
        onUseReroute={(shown) => {
          const { alert } = shown;
          void trips.acceptReroute(shown).then((taken) => {
            // Taken: the new route comes with the next refresh. Not: it went stale, look again.
            if (taken) run.rerouted(alert.id);
            else run.checkAgain(alert.id);
          });
        }}
        tools={
          config.trips.demoTools && (
            <DemoTools
              drive={drive}
              path={run.route?.path ?? trips.route?.path ?? null}
              onChanged={() => run.checkAgain()}
            />
          )
        }
      />
    );
  }
  if (trips.screen === "detail") {
    return <TripDetail trips={trips} onStartInApp={onStartInApp} />;
  }
  return <TripList trips={trips} />;
}
