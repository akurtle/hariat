import type { LocationErrorKind } from "@/features/location/geolocate";
import { formatDistance } from "@/lib/format";

/** A fix vaguer than this can't tell reliably that a stop was reached. */
const VAGUE_M = 150;

const PROBLEM: Record<LocationErrorKind, string> = {
  denied:
    "Location is blocked, so the trip can't follow you. Allow it for this site in your browser, then try again.",
  unsupported: "This browser can't share your location here, so the trip can't follow you.",
  unavailable: "Can't find your location right now.",
  timeout: "Can't find your location right now.",
};

export interface Gps {
  problem: LocationErrorKind | null;
  accuracyM: number | null;
  /** The demo tools are pretending to drive. */
  simulated: boolean;
  retry: () => void;
}

/** Whether the trip is really following the traveller, and what to do if it isn't. */
export function GpsStatus({ gps, hasPosition }: { gps: Gps; hasPosition: boolean }) {
  if (gps.simulated) return <p className="gps">Following the simulated drive</p>;
  if (gps.problem) {
    return (
      <div className="notice gps-problem" role="status">
        <span>
          {PROBLEM[gps.problem]}
          {hasPosition && " Showing where you last were."}
        </span>
        <button type="button" className="secondary-button" onClick={gps.retry}>
          Try again
        </button>
      </div>
    );
  }
  if (!hasPosition) return null;
  const { accuracyM } = gps;
  if (accuracyM !== null && accuracyM > VAGUE_M) {
    return (
      <p className="notice">
        Your location is only accurate to about {formatDistance(accuracyM)} on this device, so stops
        may not tick off by themselves. A phone is usually much better.
      </p>
    );
  }
  return (
    <p className="gps">
      Following your location
      {accuracyM !== null && ` · accurate to about ${formatDistance(Math.max(10, accuracyM))}`}
    </p>
  );
}
