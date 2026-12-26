import { describe, expect, it } from "vitest";
import {
  isAnimating,
  isThreeD,
  nextCameraMode,
  type CameraEvent,
  type CameraMode,
} from "./cameraState";

const run = (start: CameraMode, ...events: CameraEvent["type"][]) =>
  events.reduce<CameraMode>((m, type) => nextCameraMode(m, { type } as CameraEvent), start);

describe("camera state machine", () => {
  it("goes overview → entering → driving → returning → overview", () => {
    expect(run("overview", "enter")).toBe("entering-3d");
    expect(run("overview", "enter", "entered")).toBe("driving-3d");
    expect(run("overview", "enter", "entered", "exit")).toBe("returning-2d");
    expect(run("overview", "enter", "entered", "exit", "exited")).toBe("overview");
  });

  it("reverses a transition interrupted half-way, both ways", () => {
    expect(run("overview", "enter", "exit")).toBe("returning-2d");
    expect(run("overview", "enter", "entered", "exit", "enter")).toBe("entering-3d");
  });

  it("survives rapid toggling and ends where the last press says", () => {
    expect(run("overview", "enter", "exit", "enter", "exit", "enter", "entered")).toBe(
      "driving-3d",
    );
    expect(run("overview", "enter", "exit", "enter", "exit", "exited")).toBe("overview");
  });

  it("ignores events that don't apply", () => {
    expect(run("overview", "exit")).toBe("overview");
    expect(run("overview", "entered")).toBe("overview");
    expect(run("overview", "exited")).toBe("overview");
    expect(run("driving-3d", "enter")).toBe("driving-3d");
    expect(run("driving-3d", "exited")).toBe("driving-3d");
    // A late "entered" from a cancelled entry can't jump back into 3D.
    expect(run("returning-2d", "entered")).toBe("returning-2d");
  });

  it("resets to the overview from anywhere", () => {
    for (const m of ["overview", "entering-3d", "driving-3d", "returning-2d"] as const) {
      expect(nextCameraMode(m, { type: "reset" })).toBe("overview");
    }
  });

  it("classifies the modes", () => {
    expect(isThreeD("entering-3d") && isThreeD("driving-3d")).toBe(true);
    expect(isThreeD("overview") || isThreeD("returning-2d")).toBe(false);
    expect(isAnimating("entering-3d") && isAnimating("returning-2d")).toBe(true);
    expect(isAnimating("driving-3d") || isAnimating("overview")).toBe(false);
  });
});
