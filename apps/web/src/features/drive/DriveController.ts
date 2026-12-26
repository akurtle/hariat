import type { LatLng } from "@hariat/shared";
import type { MapEventType, MapLibreMap } from "maplibre-gl";
import {
  chasePadding,
  chaseZoom,
  ENTER,
  fitOverview,
  phase,
  RECENTER,
  RETURN,
  tweenCamera,
  zeroInsets,
  type CameraPose,
  type Choreography,
  type Insets,
} from "./cameraMath";
import { isThreeD, nextCameraMode, type CameraEvent, type CameraMode } from "./cameraState";
import { damp, mercatorX, mercatorY } from "./geo";
import {
  buildingsHaveHeights,
  ensureDriveLayers,
  removeDriveLayers,
  setBuildingsVisible,
  setDriveRoute,
} from "./render/driveLayers";
import { createVehicleLayer, type VehiclePose } from "./render/vehicleLayer";
import { linePoint } from "./routeLine";
import type { DriveSnapshot } from "./snapshot";
import { VehicleTracker, type TrackerMode } from "./tracker";
import { gaitSwing, stepGait, TRAVEL, type Gait, type TravelProfile } from "./travel";

export interface DriveSettings {
  transitionMs: number;
  pitch: number;
  /** Chase zoom for driving; cycling and walking sit closer (see travel.ts). */
  zoom: number;
  buildings: boolean;
}

interface Tween {
  kind: "enter" | "return" | "recenter";
  from: CameraPose;
  /** Fixed for the return; for the others the chase pose is recomputed every frame. */
  to: CameraPose | null;
  plan: Choreography;
  start: number;
  duration: number;
}

let motionQuery: MediaQueryList | null | undefined;
/** prefers-reduced-motion, read live (the query object is made once). */
function reducedMotion(): boolean {
  motionQuery ??=
    typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
  return motionQuery?.matches ?? false;
}

/**
 * Runs the 3D drive on the app's one MapLibre map: the camera state machine,
 * the cinematic moves between 2D and 3D, the chase camera, the vehicle layer
 * (a car, a cyclist or a walker, by travel mode) and the split route line. All of it is driven by one requestAnimationFrame loop
 * with refs and MapLibre calls; React only hears a snapshot a few times a second.
 *
 * While the drive is in 3D it owns the camera (MapView is told to keep its
 * hands off). A user's pan, zoom or rotate stops the chase (Recenter resumes
 * it) rather than being fought frame by frame.
 */
export class DriveController {
  private readonly map: MapLibreMap;
  private readonly settings: DriveSettings;
  private readonly getInsets: () => Insets;
  private readonly onSnapshot: (s: DriveSnapshot) => void;

  private readonly pose: VehiclePose;
  private readonly layer;
  private camera: CameraMode = "overview";
  private following = true;
  private tracker: VehicleTracker | null = null;
  private profile: TravelProfile = TRAVEL.drive;
  private readonly gait: Gait = { phase: 0, stride: 0, spin: 0 };
  private stopsOnLine: number[] = [];
  private tween: Tween | null = null;
  private ending = false;
  private visible = true;
  /** enter() was asked for while the tab was hidden (Follow in 3D from the Trips tab). */
  private enterWhenVisible = false;
  private styleReady = false;
  private buildingState: DriveSnapshot["buildings"] = "off";
  private buildingsChecked = false;
  private savedMaxPitch: number | null = null;

  private raf = 0;
  private reportedError = false;
  private lastFrame = 0;
  private lastSnapshot = 0;
  private lastSplitAt = 0;
  private lastSplitAlong = -1;
  private chaseZoomNow: number;
  private insets: Insets = zeroInsets();
  private insetsAt = -Infinity;
  private readonly chase: CameraPose = {
    lng: 0,
    lat: 0,
    zoom: 0,
    bearing: 0,
    pitch: 0,
    padding: zeroInsets(),
  };
  private readonly frameCam: CameraPose = {
    lng: 0,
    lat: 0,
    zoom: 0,
    bearing: 0,
    pitch: 0,
    padding: zeroInsets(),
  };
  private readonly scratch = linePoint();
  private readonly unsubscribe: (() => void)[] = [];

  constructor(
    map: MapLibreMap,
    settings: DriveSettings,
    getInsets: () => Insets,
    onSnapshot: (s: DriveSnapshot) => void,
  ) {
    this.map = map;
    this.settings = settings;
    this.getInsets = getInsets;
    this.onSnapshot = onSnapshot;
    this.chaseZoomNow = this.baseZoom();
    this.pose = {
      avatar: "car",
      lng: 0,
      lat: 0,
      bearing: 0,
      reveal: 0,
      sizePx: TRAVEL.drive.sizePx,
      swing: 0,
      spin: 0,
    };
    this.layer = createVehicleLayer(this.pose);

    const on = (type: keyof MapEventType, fn: (e: object) => void) => {
      map.on(type, fn);
      this.unsubscribe.push(() => map.off(type, fn));
    };
    // A pan, zoom, rotate or tilt by the user (MapLibre marks those with originalEvent).
    const onUser = (e: object) => {
      if ("originalEvent" in e && e.originalEvent) this.userMovedCamera();
    };
    on("dragstart", onUser);
    on("zoomstart", onUser);
    on("rotatestart", onUser);
    on("pitchstart", onUser);
    // Sources and layers need a loaded style; a WebGL context restore rebuilds the
    // style without custom layers, so they're added again after either.
    const ready = () => {
      this.styleReady = true;
      this.syncLayers();
    };
    on("load", ready);
    on("style.load", ready);
    on("idle", () => {
      if (!this.styleReady) ready();
      this.checkBuildings();
    });
    on("webglcontextlost", () => {
      this.styleReady = false;
    });
    on("webglcontextrestored", () => map.once("idle", ready));
    if (map.isStyleLoaded()) this.styleReady = true;
  }

  // ── Session ────────────────────────────────────────────────────────────────

  /**
   * Starts a drive (or ride, or walk) along `path` and flies into 3D. `stops`
   * are the stops still ahead on that path, in order (not the origin), for
   * "next stop" distances; `travel` says what is followed and how.
   */
  start(
    mode: TrackerMode,
    path: readonly LatLng[],
    stops: readonly LatLng[],
    travel: TravelProfile,
    demo?: { baseMps: number; factor: number },
  ): void {
    this.removeSession();
    this.profile = travel;
    this.pose.avatar = travel.avatar;
    this.pose.sizePx = travel.sizePx;
    this.gait.phase = this.gait.stride = this.gait.spin = 0;
    this.pose.swing = this.pose.spin = 0;
    this.chaseZoomNow = this.baseZoom();
    const tracker = new VehicleTracker(mode, travel.tracker);
    if (demo) {
      tracker.demoBaseMps = demo.baseMps;
      tracker.demoFactor = demo.factor;
    }
    this.tracker = tracker;
    this.ending = false;
    this.buildingsChecked = false;
    this.buildingState = this.settings.buildings ? "on" : "off";
    this.setRoute(path, stops);
    this.syncLayers();
    this.enter();
  }

  /** A new route for the running drive (a re-route): the car carries on from where it is. */
  setRoute(path: readonly LatLng[], stops: readonly LatLng[]): void {
    const t = this.tracker;
    if (!t || path.length < 2) return;
    t.setRoute(path);
    this.stopsOnLine = t.line ? t.line.stopsAlong(stops) : [];
    this.lastSplitAlong = -1;
    this.pushSplit(performance.now(), true);
    this.kick();
  }

  fix(p: LatLng, accuracyM: number | null): void {
    this.tracker?.fix(p, accuracyM, performance.now());
    this.kick();
  }

  /** Ends the drive: back to the overview (animated from 3D), then the car and layers go. */
  end(): void {
    if (!this.tracker) return;
    this.ending = true;
    this.tracker.setPlaying(false);
    if (isThreeD(this.camera) && this.visible) this.exit();
    else this.removeSession();
    this.emit(true);
  }

  // ── Demo playback ──────────────────────────────────────────────────────────

  play(): void {
    if (this.tracker?.arrived) this.tracker.restart();
    this.tracker?.setPlaying(true);
    this.emit(true);
    this.kick();
  }
  pause(): void {
    this.tracker?.setPlaying(false);
    this.emit(true);
  }
  restart(): void {
    const t = this.tracker;
    if (!t) return;
    t.restart();
    t.setPlaying(true);
    this.lastSplitAlong = -1;
    if (this.camera === "driving-3d") this.recenter();
    this.emit(true);
    this.kick();
  }
  setSpeed(factor: number): void {
    if (this.tracker) this.tracker.demoFactor = factor;
    this.emit(true);
  }

  // ── Camera ─────────────────────────────────────────────────────────────────

  private dispatch(event: CameraEvent): void {
    this.camera = nextCameraMode(this.camera, event);
  }

  /** 2D → 3D (Start Trip, or the 3D toggle), from wherever the camera is now. */
  enter(): void {
    if (!this.tracker) return;
    if (!this.visible) {
      this.enterWhenVisible = true;
      return;
    }
    this.dispatch({ type: "enter" });
    if (this.camera !== "entering-3d") return;
    this.following = true;
    this.allowPitch();
    this.startTween("enter", ENTER, this.settings.transitionMs);
    setBuildingsVisible(this.map, this.buildingState === "on");
  }

  /** 3D → 2D overview (the 2D toggle, or End Trip). The trip keeps running. */
  exit(): void {
    this.dispatch({ type: "exit" });
    if (this.camera !== "returning-2d") return;
    const to = this.overviewPose();
    this.startTween("return", RETURN, this.settings.transitionMs * 0.6, to);
    setBuildingsVisible(this.map, false);
  }

  /** Back behind the car after the user looked around. */
  recenter(): void {
    if (!this.tracker) return;
    if (this.camera === "overview" || this.camera === "returning-2d") return this.enter();
    this.following = true;
    this.startTween("recenter", RECENTER, Math.min(1_000, this.settings.transitionMs * 0.35));
    this.emit(true);
  }

  /** The Drive tab is shown or hidden. Hidden: the map goes back to the other tabs, flat. */
  setVisible(visible: boolean): void {
    if (visible === this.visible) return;
    this.visible = visible;
    if (!visible) {
      if (this.tracker?.mode === "demo") this.tracker.setPlaying(false);
      if (this.camera !== "overview") this.resetCameraNow();
    }
    this.syncLayers();
    if (visible && this.enterWhenVisible) this.enter();
    this.enterWhenVisible = false;
    this.emit(true);
  }

  private startTween(
    kind: Tween["kind"],
    plan: Choreography,
    duration: number,
    to: CameraPose | null = null,
  ) {
    this.tween = {
      kind,
      from: this.currentPose(),
      to,
      plan,
      start: performance.now(),
      duration: reducedMotion() ? 0 : Math.max(0, duration),
    };
    this.emit(true);
    this.kick();
  }

  private currentPose(): CameraPose {
    const c = this.map.getCenter();
    const p = this.map.getPadding();
    return {
      lng: c.lng,
      lat: c.lat,
      zoom: this.map.getZoom(),
      bearing: this.map.getBearing(),
      pitch: this.map.getPitch(),
      padding: { top: p.top ?? 0, right: p.right ?? 0, bottom: p.bottom ?? 0, left: p.left ?? 0 },
    };
  }

  private viewport() {
    const c = this.map.getContainer();
    return {
      width: c.clientWidth || window.innerWidth,
      height: c.clientHeight || window.innerHeight,
    };
  }

  /** The panel's footprint, re-measured at most twice a second. */
  private currentInsets(now: number): Insets {
    if (now - this.insetsAt > 500) {
      this.insets = this.getInsets();
      this.insetsAt = now;
    }
    return this.insets;
  }

  /** Behind and above the car, looking down the road; the car in the lower middle. */
  private chasePose(now: number, dt: number): CameraPose {
    const t = this.tracker!;
    const frame = t.frame;
    const out = this.chase;
    if (t.hasPosition) {
      out.lng = t.rendered.lng;
      out.lat = t.rendered.lat;
      out.bearing = frame.cameraHeading;
    } else if (t.line) {
      const at = t.line.pointAt(0, this.scratch);
      out.lng = at.lng;
      out.lat = at.lat;
      out.bearing = t.initialHeading;
    }
    this.chaseZoomNow = damp(
      this.chaseZoomNow,
      chaseZoom(this.baseZoom(), frame.speedMps, this.profile.maxPullback),
      0.8,
      dt,
    );
    out.zoom = this.chaseZoomNow;
    out.pitch = Math.min(this.settings.pitch, this.map.getMaxPitch());
    const pad = chasePadding(this.viewport(), this.currentInsets(now));
    out.padding.top = pad.top;
    out.padding.right = pad.right;
    out.padding.bottom = pad.bottom;
    out.padding.left = pad.left;
    return out;
  }

  /** The chase zoom for this travel mode: closer for a cyclist, closer still for a walker. */
  private baseZoom(): number {
    return Math.min(20, this.settings.zoom + this.profile.zoomOffset);
  }

  /** The remaining route (or all of it, when ending), flat and north-up, clear of the panel. */
  private overviewPose(): CameraPose {
    const t = this.tracker;
    const vp = this.viewport();
    const insets = this.getInsets();
    if (!t?.line) return { ...this.currentPose(), pitch: 0, bearing: 0, padding: zeroInsets() };
    const b = t.line.mercatorBounds(this.ending ? 0 : t.renderAlong);
    if (t.hasPosition) {
      const x = mercatorX(t.rendered.lng);
      const y = mercatorY(t.rendered.lat);
      b.minX = Math.min(b.minX, x);
      b.maxX = Math.max(b.maxX, x);
      b.minY = Math.min(b.minY, y);
      b.maxY = Math.max(b.maxY, y);
    }
    return fitOverview(b, vp, insets, 16);
  }

  private applyCamera(p: CameraPose): void {
    this.map.jumpTo({
      center: [p.lng, p.lat],
      zoom: p.zoom,
      bearing: p.bearing,
      pitch: p.pitch,
      padding: p.padding,
    });
  }

  /** MapLibre stops at 60° by default; the chase camera may tilt a little further. */
  private allowPitch(): void {
    const max = this.map.getMaxPitch();
    if (max >= this.settings.pitch) return;
    this.savedMaxPitch ??= max;
    try {
      this.map.setMaxPitch(this.settings.pitch);
    } catch {
      // Out of the engine's range: the chase uses what it allows.
    }
  }

  private restorePitch(): void {
    if (this.savedMaxPitch === null) return;
    if (this.map.getPitch() <= this.savedMaxPitch) {
      this.map.setMaxPitch(this.savedMaxPitch);
      this.savedMaxPitch = null;
    }
  }

  /** No animation: straight back to a flat, north-up map with no padding. */
  private resetCameraNow(): void {
    this.tween = null;
    this.dispatch({ type: "reset" });
    this.map.jumpTo({ pitch: 0, bearing: 0, padding: zeroInsets() });
    this.restorePitch();
    setBuildingsVisible(this.map, false);
  }

  private userMovedCamera(): void {
    if (this.camera === "entering-3d" || (this.camera === "driving-3d" && this.tween)) {
      // Take over mid-move: stay in 3D, stop chasing; Recenter brings it back.
      this.tween = null;
      this.dispatch({ type: "entered" });
      this.following = false;
    } else if (this.camera === "driving-3d") {
      this.following = false;
    } else if (this.camera === "returning-2d") {
      this.tween = null;
      this.dispatch({ type: "exited" });
      this.map.setPadding(zeroInsets());
      this.restorePitch();
      if (this.ending) this.removeSession();
    }
    this.emit(true);
  }

  // ── Frame loop ─────────────────────────────────────────────────────────────

  private kick(): void {
    if (this.raf) return;
    this.lastFrame = performance.now();
    this.raf = requestAnimationFrame(this.tick);
  }

  /**
   * One rAF chain at most: `raf` is -1 while a frame runs, so a tween started
   * from inside the frame doesn't start a second chain. A frame that throws is
   * reported once and the loop carries on, rather than dying silently.
   */
  private readonly tick = (now: number) => {
    this.raf = -1;
    try {
      this.frame(now);
    } catch (err) {
      if (!this.reportedError) console.error("3D drive: a frame failed", err);
      this.reportedError = true;
    }
    this.raf = this.tracker || this.tween ? requestAnimationFrame(this.tick) : 0;
  };

  private frame(now: number): void {
    const dt = Math.min(0.1, Math.max(0, (now - this.lastFrame) / 1000));
    this.lastFrame = now;
    const t = this.tracker;
    if (!t && !this.tween) return;

    if (t) {
      const frame = t.update(dt, now);
      this.pose.lng = t.rendered.lng;
      this.pose.lat = t.rendered.lat;
      this.pose.bearing = frame.heading;
      // Legs and wheels keep pace with the figure's speed.
      stepGait(this.gait, this.profile, frame.speedMps, dt);
      this.pose.swing = gaitSwing(this.gait, this.profile);
      this.pose.spin = this.gait.spin;
      // A first GPS fix, or one far from the last: glide there rather than cut (also mid-entry,
      // whose target just moved).
      const gliding = this.tween && this.tween.kind !== "return";
      if (frame.teleported && this.following && (gliding || this.camera === "driving-3d")) {
        this.startTween(
          "recenter",
          RECENTER,
          Math.max(900, Math.min(1_400, this.settings.transitionMs * 0.4)),
        );
      }
    }

    // Camera.
    const tw = this.tween;
    if (tw && t) {
      const k = tw.duration <= 0 ? 1 : Math.min(1, (now - tw.start) / tw.duration);
      const to = tw.to ?? this.chasePose(now, dt);
      this.applyCamera(tweenCamera(tw.from, to, k, tw.plan, this.frameCam));
      // The car appears while the camera tilts down to it, and leaves as the drive ends.
      const target = this.revealTarget();
      if (tw.kind === "enter")
        this.pose.reveal = Math.max(this.pose.reveal, target * phase(k, 0.4, 0.78));
      else if (tw.kind === "return" && this.ending)
        this.pose.reveal = Math.min(this.pose.reveal, 1 - phase(k, 0, 0.5));
      else this.pose.reveal = this.stepReveal(target, dt);
      if (k >= 1) this.finishTween(tw);
    } else if (t) {
      this.pose.reveal = this.stepReveal(this.revealTarget(), dt);
      if (this.camera === "driving-3d" && this.following && this.visible) {
        this.applyCamera(this.chasePose(now, dt));
      }
    } else {
      this.tween = null;
    }

    if (this.tracker) {
      this.pushSplit(now, false);
      this.map.triggerRepaint();
    }
    if (now - this.lastSnapshot > 250) this.emit(false);
  }

  private revealTarget(): number {
    const t = this.tracker;
    return t && t.hasPosition && !this.ending && this.visible ? 1 : 0;
  }

  private stepReveal(target: number, dt: number): number {
    if (reducedMotion()) return target;
    const step = dt * 2.5;
    const r = this.pose.reveal;
    return target > r ? Math.min(target, r + step) : Math.max(target, r - step);
  }

  private finishTween(tw: Tween): void {
    this.tween = null;
    if (tw.kind === "return") {
      this.dispatch({ type: "exited" });
      this.map.setPadding(zeroInsets());
      this.restorePitch();
      if (this.ending) this.removeSession();
    } else {
      this.dispatch({ type: "entered" });
      this.following = true;
      if (tw.kind === "enter") {
        this.pose.reveal = this.revealTarget();
        if (this.tracker?.mode === "demo" && !this.tracker.arrived) this.tracker.setPlaying(true);
      }
    }
    this.emit(true);
  }

  // ── Map layers ─────────────────────────────────────────────────────────────

  private syncLayers(): void {
    if (!this.styleReady) return;
    try {
      if (this.tracker && this.visible) {
        ensureDriveLayers(this.map, this.layer, { buildings: this.buildingState === "on" });
        setBuildingsVisible(this.map, this.buildingState === "on" && isThreeD(this.camera));
        this.lastSplitAlong = -1;
        this.pushSplit(performance.now(), true);
      } else {
        removeDriveLayers(this.map);
      }
    } catch {
      // The style is mid-rebuild (context restore); the next style.load retries.
    }
  }

  /** Re-splits the line into driven and ahead, at most 10 times a second. */
  private pushSplit(now: number, force: boolean): void {
    const t = this.tracker;
    if (!t?.line || !this.styleReady || !this.visible) return;
    const along = t.hasPosition ? t.renderAlong : 0;
    if (!force && (Math.abs(along - this.lastSplitAlong) < 2 || now - this.lastSplitAt < 100))
      return;
    this.lastSplitAlong = along;
    this.lastSplitAt = now;
    try {
      setDriveRoute(this.map, t.line.coordinatesTo(along), t.line.coordinatesFrom(along));
    } catch {
      // Sources not there yet; syncLayers adds them.
    }
  }

  /** Once per drive, in 3D: do the tiles here actually carry building heights? */
  private checkBuildings(): void {
    if (this.buildingsChecked || this.buildingState !== "on" || this.camera !== "driving-3d")
      return;
    if (this.map.getZoom() < 14) return;
    const has = buildingsHaveHeights(this.map);
    if (has === null) return;
    this.buildingsChecked = true;
    if (!has) {
      this.buildingState = "unavailable";
      setBuildingsVisible(this.map, false);
      this.emit(true);
    }
  }

  private removeSession(): void {
    this.tracker = null;
    this.ending = false;
    this.pose.reveal = 0;
    this.stopsOnLine = [];
    this.syncLayers();
    this.emit(true);
  }

  // ── Snapshot for React ─────────────────────────────────────────────────────

  private emit(force: boolean): void {
    const now = performance.now();
    if (!force && now - this.lastSnapshot < 250) return;
    this.lastSnapshot = now;
    const t = this.tracker;
    const along = t?.hasPosition ? t.renderAlong : 0;
    let next: number | null = null;
    for (let i = 0; i < this.stopsOnLine.length; i++) {
      if (this.stopsOnLine[i]! > along + 8) {
        next = i;
        break;
      }
    }
    this.onSnapshot({
      camera: this.camera,
      following: this.following,
      session: t ? t.mode : null,
      hasPosition: t?.hasPosition ?? false,
      leftM: t?.line ? Math.max(0, t.line.length - along) : null,
      lengthM: t?.line ? t.line.length : null,
      toNextM: next !== null ? this.stopsOnLine[next]! - along : null,
      nextOnLine: next,
      offLine: t ? t.mode === "live" && t.hasPosition && !t.navSnapped : false,
      playing: t?.playing ?? false,
      arrived: t?.arrived ?? false,
      speedFactor: t?.demoFactor ?? 1,
      buildings: t ? this.buildingState : "off",
    });
  }

  /** Stops everything and takes the drive's layers off the map. */
  destroy(): void {
    if (this.raf > 0) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.unsubscribe.forEach((f) => f());
    this.tween = null;
    this.tracker = null;
    try {
      if (this.camera !== "overview")
        this.map.jumpTo({ pitch: 0, bearing: 0, padding: zeroInsets() });
      removeDriveLayers(this.map);
    } catch {
      // The map is already gone.
    }
  }
}
