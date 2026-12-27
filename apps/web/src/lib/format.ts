/**
 * Display text for distances and durations from the routing provider. These
 * only format numbers the provider returned; nothing here estimates anything.
 */

export function formatDistance(meters: number): string {
  const rounded = Math.round(meters / 10) * 10;
  if (rounded < 1000) return `${rounded} m`;
  const km = meters / 1000;
  return `${km < 9.95 ? km.toFixed(1) : Math.round(km)} km`;
}

export function formatDuration(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** "4:52 pm" on this device's clock. */
export const clockTime = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }).toLowerCase();

/** Local arrival time if leaving now, e.g. "4:05 PM". */
export function formatArrival(seconds: number, now: Date, locale?: string): string {
  const at = new Date(now.getTime() + seconds * 1000);
  return at.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
}
