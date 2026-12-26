/**
 * The navigation camera's state machine. It is separate from whether a trip is
 * running: going back to the 2D overview never ends the trip, and changing
 * perspective never restarts GPS tracking.
 *
 *   overview ──enter──▶ entering-3d ──entered──▶ driving-3d
 *      ▲                    │  ▲                     │
 *      │                  exit enter                exit
 *   exited                  ▼  │                     │
 *      └──────────────── returning-2d ◀──────────────┘
 *
 * A transition interrupted half-way (exit while entering, enter while
 * returning) starts the other animation from wherever the camera is, so rapid
 * toggling never queues animations or leaves the camera stranded.
 */
export type CameraMode = "overview" | "entering-3d" | "driving-3d" | "returning-2d";

export type CameraEvent =
  /** Start Trip, or the 3D toggle. */
  | { type: "enter" }
  /** The entry animation finished (or was skipped for reduced motion). */
  | { type: "entered" }
  /** The 2D toggle, or End Trip. */
  | { type: "exit" }
  /** The return animation finished. */
  | { type: "exited" }
  /** The map went away or the drive tab closed: drop straight to the overview. */
  | { type: "reset" };

export function nextCameraMode(mode: CameraMode, event: CameraEvent): CameraMode {
  switch (event.type) {
    case "reset":
      return "overview";
    case "enter":
      return mode === "overview" || mode === "returning-2d" ? "entering-3d" : mode;
    case "entered":
      return mode === "entering-3d" ? "driving-3d" : mode;
    case "exit":
      return mode === "entering-3d" || mode === "driving-3d" ? "returning-2d" : mode;
    case "exited":
      return mode === "returning-2d" ? "overview" : mode;
  }
}

/** The camera is 3D, or on its way there. */
export const isThreeD = (mode: CameraMode) => mode === "entering-3d" || mode === "driving-3d";

/** An animation owns the camera right now. */
export const isAnimating = (mode: CameraMode) => mode === "entering-3d" || mode === "returning-2d";
