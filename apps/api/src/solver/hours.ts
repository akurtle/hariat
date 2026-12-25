import type { OpeningStatus, PlaceHours } from "@hariat/shared";

const DAY = 1440;
const WEEK = 7 * DAY;

/** Minutes since Sunday 00:00 in the place's local time. */
export function weekMinute(ms: number, utcOffsetMinutes: number): number {
  const d = new Date(ms + utcOffsetMinutes * 60_000);
  return d.getUTCDay() * DAY + d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60;
}

const point = (p: { day: number; hour: number; minute: number }) =>
  p.day * DAY + p.hour * 60 + p.minute;

/** Each period as [start, end) in week minutes; end may run past the week's end. */
function intervals(hours: PlaceHours): [number, number][] {
  return hours.periods.map((p) => {
    const start = point(p.open);
    // No close: always open (Google's 24-hour encoding).
    if (!p.close) return [start, start + 2 * WEEK];
    let end = point(p.close);
    if (end <= start) end += WEEK;
    return [start, end];
  });
}

export interface OpeningCheck {
  status: OpeningStatus;
  /** Minutes to wait for opening (only for "opens_later"). */
  waitMinutes: number;
}

/**
 * Is the place open at `arriveMs`, and does it stay open for the whole visit?
 * If it's closed but opens within `maxWaitMinutes`, the answer is "opens_later"
 * with the wait. No hours means "unknown": never treated as open.
 */
export function checkOpening(
  hours: PlaceHours | undefined,
  arriveMs: number,
  visitMinutes: number,
  maxWaitMinutes: number,
): OpeningCheck {
  if (!hours) return { status: "unknown", waitMinutes: 0 };
  const t = weekMinute(arriveMs, hours.utcOffsetMinutes);
  const spans = intervals(hours);

  for (const [start, end] of spans) {
    for (const at of [t, t + WEEK]) {
      if (at >= start && at < end) {
        return {
          status: end - at >= visitMinutes ? "open" : "closes_during_visit",
          waitMinutes: 0,
        };
      }
    }
  }

  let wait = Infinity;
  for (const [start] of spans) {
    for (const s of [start, start + WEEK]) if (s >= t) wait = Math.min(wait, s - t);
  }
  if (wait > maxWaitMinutes) return { status: "closed", waitMinutes: 0 };
  const waitMinutes = Math.ceil(wait);
  const after = checkOpening(hours, arriveMs + waitMinutes * 60_000, visitMinutes, 0);
  return after.status === "open"
    ? { status: "opens_later", waitMinutes }
    : { status: after.status, waitMinutes };
}
