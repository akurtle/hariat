import type { LatLng } from "@hariat/shared";
import { bearingDeg, clamp, damp, dampAngle, distanceM, lerpAngle } from "./geo";
import { linePoint, RouteLine } from "./routeLine";

/**
 * Where the car (or cyclist, or walker) is, kept as three separate positions:
 *
 * - **raw**: the last GPS fix, exactly as the browser gave it (live mode only);
 * - **navigation**: that fix matched onto the route line, after rejecting
 *   implausible jumps (or the raw fix itself when it's genuinely off the route);
 * - **rendered**: what is drawn this frame, eased towards the navigation
 *   position along the road so the car never teleports or cuts a corner.
 *
 * In demo mode there is no raw position: the navigation position is moved
 * along the route by a simulated speed, and is never presented as GPS.
 *
 * Pure and frame-driven (`update(dt)`), so it is tested without a browser.
 */
export type TrackerMode = "demo" | "live";

export interface TrackerOptions {
  /** A fix this close to the line (or 1.5 × its accuracy) is snapped onto it. */
  snapM: number;
  /** Faster than this between fixes is a GPS jump, not driving. */
  maxSpeedMps: number;
  /** Backward moves smaller than this are GPS noise: the car holds still. */
  backtrackM: number;
  /** Consecutive implausible fixes before believing them (a tunnel exit, say). */
  jumpConfirmFixes: number;
  /** How far past the last fix the car may coast while waiting for the next. */
  predictS: number;
  /** Below this speed the heading is held (GPS bearings wander at a standstill). */
  standstillMps: number;
  /** How far down the road the camera looks into bends, metres (plus a little per m/s). */
  lookAheadM: number;
  /** Demo: how much to slow for a sharp turn (0 none … 1 to a stop). */
  turnSlowdown: number;
}

export const TRACKER_DEFAULTS: TrackerOptions = {
  snapM: 35,
  maxSpeedMps: 70,
  backtrackM: 25,
  jumpConfirmFixes: 2,
  predictS: 1.2,
  standstillMps: 0.8,
  lookAheadM: 40,
  turnSlowdown: 0.55,
};

export interface TrackerFrame {
  /** The car's heading in degrees, smoothed. */
  heading: number;
  /** The camera's heading: the car's, leaning into the road ahead before turns. */
  cameraHeading: number;
  /** Smoothed speed estimate (demo: simulated), metres per second. */
  speedMps: number;
  /** The rendered position moved more than a jump's worth: the camera should glide, not cut. */
  teleported: boolean;
}

export class VehicleTracker {
  readonly mode: TrackerMode;
  private readonly opts: TrackerOptions;
  line: RouteLine | null = null;

  /** Last GPS fix (live). */
  raw: LatLng | null = null;
  rawAccuracyM: number | null = null;
  private rawAt = 0;

  /** Navigation position: distance along the line, or an unsnapped point when off it. */
  navAlong = 0;
  navSnapped = true;
  private navPoint: LatLng = { lat: 0, lng: 0 };
  private navBearing: number | null = null;
  private jumpStreak = 0;

  /** Rendered position. */
  readonly rendered: LatLng = { lat: 0, lng: 0 };
  renderAlong = 0;
  /** False until there is something truthful to draw (live: the first fix). */
  hasPosition = false;

  private heading = 0;
  private cameraHeading = 0;
  private speed = 0;
  private teleport = false;
  private readonly scratch = linePoint();
  readonly frame: TrackerFrame = { heading: 0, cameraHeading: 0, speedMps: 0, teleported: false };

  // Demo playback.
  playing = false;
  /** Metres per second at 1×: the provider's own average for the route. */
  demoBaseMps = 12;
  demoFactor = 1;
  arrived = false;

  constructor(mode: TrackerMode, options: Partial<TrackerOptions> = {}) {
    this.mode = mode;
    this.opts = { ...TRACKER_DEFAULTS, ...options };
  }

  /**
   * Swaps in a new route line (first route, or a re-route) without a jump: the
   * rendered position is re-projected onto the new line and the heading kept.
   */
  setRoute(path: readonly LatLng[]): void {
    const line = new RouteLine(path);
    if (!line.usable) return;
    const first = this.line === null;
    this.line = line;
    if (first && !this.hasPosition) {
      if (this.mode === "demo") {
        line.pointAt(0, this.scratch);
        this.rendered.lat = this.scratch.lat;
        this.rendered.lng = this.scratch.lng;
        this.hasPosition = true;
      }
      this.navAlong = 0;
      this.renderAlong = 0;
      this.heading = this.cameraHeading = line.headingAt(0, 0, 25);
      this.syncFrame();
      return;
    }
    const from = this.hasPosition ? this.rendered : (this.raw ?? line.points[0]!);
    const { along, offsetM } = line.project(from);
    this.renderAlong = along;
    this.navAlong = this.navSnapped && offsetM < this.opts.snapM * 2 ? along : this.navAlong;
    if (this.mode === "live" && this.raw) {
      const p = line.project(this.raw);
      this.navAlong = p.along;
      this.navSnapped = p.offsetM <= this.snapRadius();
    }
    this.arrived = this.mode === "demo" && this.navAlong >= line.length - 0.5;
  }

  /** Points the heading down the road, for the camera's entry move. */
  get initialHeading(): number {
    return this.line ? this.line.headingAt(this.renderAlong, 0, 25) : 0;
  }

  private snapRadius(): number {
    return Math.max(this.opts.snapM, 1.5 * (this.rawAccuracyM ?? 0));
  }

  /** A GPS fix (live mode). `nowMs` is the time it arrived. */
  fix(p: LatLng, accuracyM: number | null, nowMs: number): void {
    if (this.mode !== "live") return;
    const prevRaw = this.raw;
    const dtFix = prevRaw ? Math.max(0.2, (nowMs - this.rawAt) / 1000) : 1;
    this.raw = { lat: p.lat, lng: p.lng };
    this.rawAccuracyM = accuracyM;
    this.rawAt = nowMs;
    const line = this.line;
    const firstFix = !this.hasPosition;

    if (line) {
      // Search near where the car was, so a route that doubles back can't steal the match.
      const window = firstFix
        ? line.project(p)
        : line.project(p, this.navAlong - 150, this.navAlong + this.opts.maxSpeedMps * dtFix + 250);
      const snapped = window.offsetM <= this.snapRadius();
      if (snapped) {
        const step = window.along - this.navAlong;
        const plausible =
          firstFix ||
          !this.navSnapped ||
          Math.abs(step) <= this.opts.maxSpeedMps * dtFix + (accuracyM ?? 0) + 30;
        if (!plausible && ++this.jumpStreak < this.opts.jumpConfirmFixes) return;
        this.jumpStreak = 0;
        if (!firstFix && this.navSnapped && step < 0 && step > -this.opts.backtrackM) {
          // Jitter backwards along the road: hold position, and let the speed decay.
          this.speed = damp(this.speed, 0, 1.5, dtFix);
        } else {
          if (!firstFix && this.navSnapped) {
            this.speed = damp(this.speed, Math.max(0, step / dtFix), 2.5, 1);
          }
          this.navAlong = window.along;
        }
        this.navSnapped = true;
      } else {
        this.jumpStreak = 0;
        this.offRouteFix(p, prevRaw, dtFix);
      }
    } else {
      this.offRouteFix(p, prevRaw, dtFix);
    }

    if (firstFix) {
      this.placeAtNavigation();
      this.hasPosition = true;
      this.teleport = true;
    } else if (distanceM(this.rendered, this.navigationPoint()) > 300) {
      this.placeAtNavigation();
      this.teleport = true;
    }
  }

  private offRouteFix(p: LatLng, prev: LatLng | null, dtFix: number): void {
    if (prev && distanceM(prev, p) > 3) {
      this.navBearing = bearingDeg(prev, p);
      this.speed = damp(this.speed, distanceM(prev, p) / dtFix, 2.5, 1);
    }
    this.navPoint = { lat: p.lat, lng: p.lng };
    this.navSnapped = false;
  }

  /** Where the navigation position is, as a point. */
  navigationPoint(): LatLng {
    if (this.navSnapped && this.line) {
      const at = this.line.pointAt(this.navAlong, this.scratch);
      return { lat: at.lat, lng: at.lng };
    }
    return this.navPoint;
  }

  private placeAtNavigation(): void {
    const at = this.navigationPoint();
    this.rendered.lat = at.lat;
    this.rendered.lng = at.lng;
    this.renderAlong = this.navAlong;
    if (this.line && this.navSnapped) {
      this.heading = this.cameraHeading = this.line.headingAt(this.navAlong, 3, 20);
    } else if (this.navBearing !== null) {
      this.heading = this.cameraHeading = this.navBearing;
    }
  }

  /** Demo: Play / Pause / Restart and the speed multiplier. */
  setPlaying(playing: boolean): void {
    this.playing = playing && !this.arrived;
  }
  restart(): void {
    this.navAlong = 0;
    this.renderAlong = 0;
    this.arrived = false;
    this.speed = 0;
    if (this.line) {
      this.line.pointAt(0, this.scratch);
      this.rendered.lat = this.scratch.lat;
      this.rendered.lng = this.scratch.lng;
      this.heading = this.cameraHeading = this.line.headingAt(0, 0, 25);
    }
    this.teleport = true;
  }

  /** Advances one frame of `dt` seconds. */
  update(dt: number, nowMs: number): TrackerFrame {
    const line = this.line;
    if (!this.hasPosition) return this.syncFrame();
    if (this.mode === "demo") this.updateDemo(dt, line);
    else this.updateLive(dt, nowMs, line);

    // Heading: the road's direction across a small window, eased so corners are rounded.
    let target = this.heading;
    let lookAhead = this.heading;
    const moving = this.speed >= this.opts.standstillMps || this.mode === "demo";
    if (line && this.navSnapped) {
      target = line.headingAt(this.renderAlong, 3, 8 + this.speed * 0.6);
      lookAhead = line.headingAt(this.renderAlong, 0, this.opts.lookAheadM + this.speed * 1.8);
    } else if (this.navBearing !== null) {
      target = lookAhead = this.navBearing;
    }
    if (moving || this.teleport) {
      this.heading = dampAngle(this.heading, target, 7, dt);
      // The camera leans a third of the way into the bend ahead, and turns slower than the car.
      const camTarget = lerpAngle(this.heading, lookAhead, 0.35);
      this.cameraHeading = dampAngle(this.cameraHeading, camTarget, 2.4, dt);
    }
    return this.syncFrame();
  }

  private updateDemo(dt: number, line: RouteLine | null): void {
    if (!line) return;
    if (this.playing) {
      // Ease off before a sharp turn so the car visibly takes the corner.
      const turn = line.turnAhead(this.navAlong, 45);
      const slow = 1 - this.opts.turnSlowdown * clamp((turn - 20) / 70, 0, 1);
      const target = this.demoBaseMps * this.demoFactor * slow;
      this.speed = damp(this.speed, target, 1.8, dt);
      this.navAlong = Math.min(line.length, this.navAlong + this.speed * dt);
      if (this.navAlong >= line.length - 0.01) {
        this.navAlong = line.length;
        this.arrived = true;
        this.playing = false;
      }
    } else {
      this.speed = damp(this.speed, 0, 4, dt);
    }
    this.renderAlong = this.navAlong;
    line.pointAt(this.renderAlong, this.scratch);
    this.rendered.lat = this.scratch.lat;
    this.rendered.lng = this.scratch.lng;
  }

  private updateLive(dt: number, nowMs: number, line: RouteLine | null): void {
    if (line && this.navSnapped) {
      // Coast past the last fix at the estimated speed, briefly, so 1 Hz GPS looks continuous.
      const since = clamp((nowMs - this.rawAt) / 1000, 0, this.opts.predictS);
      const target = Math.min(line.length, this.navAlong + this.speed * since);
      this.renderAlong = damp(this.renderAlong, target, 3.2, dt);
      line.pointAt(this.renderAlong, this.scratch);
      // A short ease on the point itself keeps a snapped↔unsnapped switch or a re-route seamless.
      this.rendered.lat = damp(this.rendered.lat, this.scratch.lat, 14, dt);
      this.rendered.lng = damp(this.rendered.lng, this.scratch.lng, 14, dt);
    } else {
      this.rendered.lat = damp(this.rendered.lat, this.navPoint.lat, 3.2, dt);
      this.rendered.lng = damp(this.rendered.lng, this.navPoint.lng, 3.2, dt);
    }
  }

  private syncFrame(): TrackerFrame {
    this.frame.heading = this.heading;
    this.frame.cameraHeading = this.cameraHeading;
    this.frame.speedMps = this.speed;
    this.frame.teleported = this.teleport;
    this.teleport = false;
    return this.frame;
  }
}
