import type { LatLng } from "@hariat/shared";

/**
 * Geodesic helpers for the 3D drive: distances and bearings on a sphere, angle
 * arithmetic that wraps at 360°, and frame-rate-independent smoothing. Pure
 * functions, so the movement and camera maths can be tested without a browser.
 */

/** Mean Earth radius (IUGG), metres. */
export const EARTH_RADIUS_M = 6_371_008.8;
const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;

/** Great-circle distance in metres (haversine). */
export function distanceM(a: LatLng, b: LatLng): number {
  const dLat = (b.lat - a.lat) * RAD;
  const dLng = (b.lng - a.lng) * RAD;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial great-circle bearing from a to b, degrees clockwise from north in [0, 360). */
export function bearingDeg(a: LatLng, b: LatLng): number {
  const φ1 = a.lat * RAD;
  const φ2 = b.lat * RAD;
  const Δλ = (b.lng - a.lng) * RAD;
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return normalizeDeg(Math.atan2(y, x) * DEG);
}

/**
 * The point a fraction `t` of the way from a to b along the great circle,
 * written into `out` (no allocation in animation loops).
 */
export function interpolate(a: LatLng, b: LatLng, t: number, out: LatLng): LatLng {
  const φ1 = a.lat * RAD;
  const λ1 = a.lng * RAD;
  const φ2 = b.lat * RAD;
  const λ2 = b.lng * RAD;
  const δ = distanceM(a, b) / EARTH_RADIUS_M;
  // Below a millimetre the slerp is ill-conditioned; a straight blend is exact enough.
  if (δ < 1e-10) {
    out.lat = a.lat + (b.lat - a.lat) * t;
    out.lng = a.lng + (b.lng - a.lng) * t;
    return out;
  }
  const sinδ = Math.sin(δ);
  const A = Math.sin((1 - t) * δ) / sinδ;
  const B = Math.sin(t * δ) / sinδ;
  const x = A * Math.cos(φ1) * Math.cos(λ1) + B * Math.cos(φ2) * Math.cos(λ2);
  const y = A * Math.cos(φ1) * Math.sin(λ1) + B * Math.cos(φ2) * Math.sin(λ2);
  const z = A * Math.sin(φ1) + B * Math.sin(φ2);
  out.lat = Math.atan2(z, Math.hypot(x, y)) * DEG;
  out.lng = Math.atan2(y, x) * DEG;
  return out;
}

/** Wraps an angle into [0, 360). */
export function normalizeDeg(d: number): number {
  const r = d % 360;
  return r < 0 ? r + 360 : r;
}

/** The signed shortest turn from `from` to `to`, in (-180, 180]. */
export function angleDelta(from: number, to: number): number {
  const d = normalizeDeg(to - from);
  return d > 180 ? d - 360 : d;
}

/** Interpolates angles the short way round. */
export function lerpAngle(a: number, b: number, t: number): number {
  return normalizeDeg(a + angleDelta(a, b) * t);
}

/**
 * Exponential smoothing that behaves the same at 30 or 144 fps: after `dt`
 * seconds, the remaining gap to `target` shrinks by e^(-lambda·dt).
 */
export function damp(current: number, target: number, lambda: number, dt: number): number {
  return target + (current - target) * Math.exp(-lambda * dt);
}

/** `damp` for bearings: turns the short way round. */
export function dampAngle(current: number, target: number, lambda: number, dt: number): number {
  return normalizeDeg(target - angleDelta(current, target) * Math.exp(-lambda * dt));
}

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Metres per CSS pixel at a latitude and MapLibre zoom (512-pixel world tiles). */
export function metersPerPixel(lat: number, zoom: number): number {
  return (2 * Math.PI * EARTH_RADIUS_M * Math.cos(lat * RAD)) / (512 * 2 ** zoom);
}

/** Web Mercator x and y in MapLibre's 0..1 world square. */
export const mercatorX = (lng: number) => (lng + 180) / 360;
export function mercatorY(lat: number): number {
  const φ = clamp(lat, -85.051129, 85.051129) * RAD;
  return 0.5 - Math.log(Math.tan(Math.PI / 4 + φ / 2)) / (2 * Math.PI);
}
export const lngFromMercatorX = (x: number) => x * 360 - 180;
export const latFromMercatorY = (y: number) =>
  (2 * Math.atan(Math.exp((0.5 - y) * 2 * Math.PI)) - Math.PI / 2) * DEG;
