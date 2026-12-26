import type { CameraMode } from "./cameraState";
import type { TrackerMode } from "./tracker";

/** What the panel shows. Sent a few times a second, never per frame. */
export interface DriveSnapshot {
  camera: CameraMode;
  /** The camera is chasing the car (false after the user pans or zooms in 3D). */
  following: boolean;
  session: TrackerMode | null;
  /** There's a position to show: always in demo, after the first GPS fix live. */
  hasPosition: boolean;
  /** Metres left along the current route line, and its whole length. */
  leftM: number | null;
  lengthM: number | null;
  /** Metres along the line to the next stop not yet passed, and which one (index into the stops given). */
  toNextM: number | null;
  nextOnLine: number | null;
  /** Live: the fix is off the route line, so the car is drawn where GPS puts it. */
  offLine: boolean;
  playing: boolean;
  arrived: boolean;
  speedFactor: number;
  buildings: "on" | "unavailable" | "off";
}

export const IDLE_SNAPSHOT: DriveSnapshot = {
  camera: "overview",
  following: true,
  session: null,
  hasPosition: false,
  leftM: null,
  lengthM: null,
  toNextM: null,
  nextOnLine: null,
  offLine: false,
  playing: false,
  arrived: false,
  speedFactor: 1,
  buildings: "off",
};
