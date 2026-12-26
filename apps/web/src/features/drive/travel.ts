import type { TravelMode } from "@hariat/shared";
import type { Avatar } from "./render/avatars";
import type { TrackerOptions } from "./tracker";

/**
 * How the 3D view follows each travel mode: what is drawn, how close the
 * camera sits, how GPS is read at that pace, and how the figure moves. A
 * walker at 1.4 m/s needs a nearer camera and much tighter GPS limits than a
 * car at 15 m/s; the same chase code serves all three.
 */
export interface TravelProfile {
  avatar: Avatar;
  /** Chase-camera zoom relative to the configured (driving) zoom. */
  zoomOffset: number;
  /** Most the chase camera pulls back at speed, zoom levels. */
  maxPullback: number;
  /** On-screen size of the figure's main dimension, CSS pixels. */
  sizePx: number;
  /** GPS reading for this pace (see VehicleTracker). */
  tracker: Partial<TrackerOptions>;
  /** Demo speed at 1× when the route has no duration, metres per second. */
  fallbackMps: number;
  /** Metres for one full gait cycle (two steps, one crank turn); 0: rigid. */
  strideM: number;
  /** Most gait cycles a second, so a 25× demo doesn't flail. */
  maxGaitHz: number;
  /** Peak limb swing, radians. */
  swingRad: number;
  /** Wheel radius for the roll, metres (0: no rolling wheels). */
  wheelM: number;
  /** Wording: "car"/"cyclist"/"walker", "drives"/"rides"/"walks", "drive"/"ride"/"walk". */
  noun: string;
  verb: string;
  trip: string;
}

export const TRAVEL: Record<TravelMode, TravelProfile> = {
  drive: {
    avatar: "car",
    zoomOffset: 0,
    maxPullback: 0.9,
    sizePx: 64,
    tracker: {},
    fallbackMps: 12,
    strideM: 0,
    maxGaitHz: 0,
    swingRad: 0,
    wheelM: 0,
    noun: "car",
    verb: "drives",
    trip: "drive",
  },
  bicycle: {
    avatar: "bike",
    zoomOffset: 0.9,
    maxPullback: 0.35,
    sizePx: 72,
    tracker: {
      snapM: 25,
      maxSpeedMps: 25,
      backtrackM: 12,
      standstillMps: 0.6,
      lookAheadM: 28,
      turnSlowdown: 0.4,
    },
    fallbackMps: 4.5,
    strideM: 2.2,
    maxGaitHz: 1.8,
    swingRad: 0.5,
    wheelM: 0.34,
    noun: "cyclist",
    verb: "rides",
    trip: "ride",
  },
  walk: {
    avatar: "person",
    zoomOffset: 1.4,
    maxPullback: 0.25,
    sizePx: 62,
    tracker: {
      snapM: 20,
      maxSpeedMps: 8,
      backtrackM: 6,
      standstillMps: 0.35,
      predictS: 1.6,
      lookAheadM: 16,
      turnSlowdown: 0.15,
    },
    fallbackMps: 1.4,
    strideM: 1.5,
    maxGaitHz: 2.2,
    swingRad: 0.55,
    wheelM: 0,
    noun: "walker",
    verb: "walks",
    trip: "walk",
  },
};

export function travelProfile(mode: TravelMode): TravelProfile {
  return TRAVEL[mode] ?? TRAVEL.drive;
}

/** The figure's gait and wheels, advanced by one frame. Pure, for tests. */
export interface Gait {
  /** Gait cycle phase, radians. */
  phase: number;
  /** 0 standing … 1 in full stride. */
  stride: number;
  /** Wheel roll, radians. */
  spin: number;
}

export function stepGait(g: Gait, p: TravelProfile, speedMps: number, dt: number): void {
  if (p.strideM > 0) {
    const hz = Math.min(p.maxGaitHz, speedMps / p.strideM);
    g.phase = (g.phase + hz * dt * 2 * Math.PI) % (2 * Math.PI);
    // Into stride over about a step, and back to standing when stopped.
    const target = Math.min(1, speedMps / 0.6);
    g.stride += (target - g.stride) * (1 - Math.exp(-6 * dt));
  }
  if (p.wheelM > 0) {
    // Real roll, capped at 3 turns a second so a fast demo doesn't strobe backwards.
    const rate = Math.min(speedMps / p.wheelM, 3 * 2 * Math.PI);
    g.spin = (g.spin + rate * dt) % (2 * Math.PI);
  }
}

export function gaitSwing(g: Gait, p: TravelProfile): number {
  return Math.sin(g.phase) * p.swingRad * g.stride;
}
