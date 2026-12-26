import { clamp, latFromMercatorY, lerpAngle, lngFromMercatorX, mercatorX, mercatorY } from "./geo";

/** Screen-space insets in CSS pixels (MapLibre's PaddingOptions shape). */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface Viewport {
  width: number;
  height: number;
}

/** Everything the drive camera sets on the map in one jumpTo. */
export interface CameraPose {
  lng: number;
  lat: number;
  zoom: number;
  bearing: number;
  pitch: number;
  padding: Insets;
}

export const zeroInsets = (): Insets => ({ top: 0, right: 0, bottom: 0, left: 0 });

export const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
export const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;
export const easeInOutSine = (t: number) => -(Math.cos(Math.PI * t) - 1) / 2;
/** Overshoots a little and settles: the car "lands" when it appears. */
export function easeOutBack(t: number): number {
  const c1 = 1.4;
  const c3 = c1 + 1;
  return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2;
}

/** Progress through the window [a, b] of an animation at time t (0..1 outside it). */
export const phase = (t: number, a: number, b: number) => clamp((t - a) / (b - a), 0, 1);

/**
 * When each channel of a camera move runs, as [start, end] windows of the whole
 * animation's 0..1 time. Overlapping windows make one coordinated move rather
 * than several disconnected ones.
 */
export interface Choreography {
  zoom: [number, number];
  bearing: [number, number];
  pitch: [number, number];
  padding: [number, number];
}

/**
 * Overview → chase: focus on the start first (zoom with the pan front-loaded),
 * then rotate to the road and tilt down while the last of the zoom settles.
 */
export const ENTER: Choreography = {
  zoom: [0, 0.82],
  bearing: [0.18, 0.88],
  pitch: [0.28, 1],
  padding: [0.38, 1],
};

/** Chase → overview: level out and turn north first, then pull back. */
export const RETURN: Choreography = {
  zoom: [0.12, 1],
  bearing: [0, 0.7],
  pitch: [0, 0.62],
  padding: [0, 0.6],
};

/** A short, gentle move back behind the car (Recenter, or a GPS jump). */
export const RECENTER: Choreography = {
  zoom: [0, 1],
  bearing: [0, 1],
  pitch: [0, 1],
  padding: [0, 1],
};

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * The camera `t` (0..1) of the way from `from` to `to`, written into `out`.
 *
 * The centre is not blended linearly with time. It follows the zoom: the share
 * of the pan done is the share of the change in map scale done, so most of the
 * pan happens while the map is zoomed out (where it is cheap on screen) and the
 * target glides into place as the map zooms in. This is the same idea as
 * MapLibre's flyTo, but with per-channel windows that flyTo can't express.
 */
export function tweenCamera(
  from: CameraPose,
  to: CameraPose,
  t: number,
  plan: Choreography,
  out: CameraPose,
): CameraPose {
  const kz = easeInOutCubic(phase(t, ...plan.zoom));
  const zoom = lerp(from.zoom, to.zoom, kz);

  let u: number;
  if (Math.abs(to.zoom - from.zoom) > 0.3) {
    const w0 = 2 ** -from.zoom;
    const w1 = 2 ** -to.zoom;
    u = clamp((w0 - 2 ** -zoom) / (w0 - w1), 0, 1);
  } else {
    u = kz;
  }
  const x0 = mercatorX(from.lng);
  const y0 = mercatorY(from.lat);
  out.lng = lngFromMercatorX(lerp(x0, mercatorX(to.lng), u));
  out.lat = latFromMercatorY(lerp(y0, mercatorY(to.lat), u));
  out.zoom = zoom;
  out.bearing = lerpAngle(from.bearing, to.bearing, easeInOutCubic(phase(t, ...plan.bearing)));
  out.pitch = lerp(from.pitch, to.pitch, easeInOutSine(phase(t, ...plan.pitch)));
  const kp = easeInOutCubic(phase(t, ...plan.padding));
  out.padding.top = lerp(from.padding.top, to.padding.top, kp);
  out.padding.right = lerp(from.padding.right, to.padding.right, kp);
  out.padding.bottom = lerp(from.padding.bottom, to.padding.bottom, kp);
  out.padding.left = lerp(from.padding.left, to.padding.left, kp);
  return out;
}

/**
 * Map padding that puts the car in the lower middle of the part of the map
 * the panel leaves visible (`insets`), so the road ahead fills the rest.
 * `anchor` is how far down that visible area the car sits (0 top, 1 bottom).
 */
export function chasePadding(viewport: Viewport, insets: Insets, anchor = 0.7): Insets {
  const visibleH = Math.max(1, viewport.height - insets.top - insets.bottom);
  // MapLibre centres the target in the padded box: top + (h - top - bottom) / 2.
  const top = 2 * (insets.top + anchor * visibleH) - viewport.height + insets.bottom;
  return {
    top: clamp(top, 0, viewport.height - insets.bottom - 2),
    right: insets.right,
    bottom: insets.bottom,
    left: insets.left,
  };
}

/** Bounds in MapLibre's 0..1 Mercator square. */
export interface MercatorBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * The north-up, flat camera that fits `bounds` inside the part of the map
 * outside `insets`, with no map padding left behind (so the rest of the app's
 * fitBounds and flyTo calls behave as before).
 */
export function fitOverview(
  bounds: MercatorBounds,
  viewport: Viewport,
  insets: Insets,
  maxZoom: number,
): CameraPose {
  const w = Math.max(40, viewport.width - insets.left - insets.right);
  const h = Math.max(40, viewport.height - insets.top - insets.bottom);
  const dx = Math.max(1e-9, bounds.maxX - bounds.minX);
  const dy = Math.max(1e-9, bounds.maxY - bounds.minY);
  const zoom = clamp(Math.log2(Math.min(w / (dx * 512), h / (dy * 512))), 0, maxZoom);
  const world = 512 * 2 ** zoom;
  // Put the bounds' centre at the centre of the visible area, not of the screen.
  const offX = (insets.left - insets.right) / 2;
  const offY = (insets.top - insets.bottom) / 2;
  const cx = (bounds.minX + bounds.maxX) / 2 - offX / world;
  const cy = (bounds.minY + bounds.maxY) / 2 - offY / world;
  return {
    lng: lngFromMercatorX(cx),
    lat: latFromMercatorY(cy),
    zoom,
    bearing: 0,
    pitch: 0,
    padding: zeroInsets(),
  };
}

/**
 * Chase zoom for a speed: pulls back a little on fast roads so more of the
 * road ahead is visible, and comes in close in town. `maxPullback` (zoom
 * levels) is smaller for a cyclist or walker, who stay the subject even in a
 * fast demo.
 */
export function chaseZoom(baseZoom: number, speedMps: number, maxPullback = 0.9): number {
  return baseZoom - maxPullback * clamp((speedMps - 8) / 25, 0, 1);
}
