import { metersBetween, type LatLng } from "@hariat/shared";

/** Whether the device is moving at driving speed, judged from its last few positions. */
export interface Motion {
  fixes: { at: number; position: LatLng; accuracyM: number }[];
  /** When it last moved faster than the limit; null if it hasn't. */
  fastAt: number | null;
}

export interface MotionLimits {
  lockKmh: number;
  /** Speed is measured over this long: two fixes a second apart say little. */
  windowMs: number;
}

export const still: Motion = { fixes: [], fastAt: null };

/**
 * Adds a position. The distance is shortened by the fixes' accuracy, so a phone lying on a
 * desk, whose position wanders, doesn't look like a car.
 */
export function addFix(
  m: Motion,
  position: LatLng,
  accuracyM: number | null,
  at: number,
  { lockKmh, windowMs }: MotionLimits,
): Motion {
  const fixes = [...m.fixes, { at, position, accuracyM: accuracyM ?? 0 }];
  // Keep one fix at least a window old to measure from, unless there was a long gap.
  while (fixes.length > 2 && at - fixes[1]!.at >= windowMs) fixes.shift();
  const from = fixes[0]!;
  const seconds = (at - from.at) / 1000;
  if (seconds * 1000 < windowMs) return { ...m, fixes };
  const moved = metersBetween(from.position, position) - Math.max(from.accuracyM, accuracyM ?? 0);
  const kmh = (moved / seconds) * 3.6;
  return { fixes, fastAt: kmh > lockKmh ? at : m.fastAt };
}
