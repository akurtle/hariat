import type { TraceStep } from "@hariat/shared";

export const ms = (n: number | null) =>
  n === null ? "–" : n < 1000 ? `${n} ms` : `${(n / 1000).toFixed(1)} s`;

export const tokens = (n: number) => (n < 1000 ? String(n) : `${(n / 1000).toFixed(1)}k`);

export const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });

/** Bar lengths, in percent of the slowest call. A call too quick to see still gets a sliver. */
export function barWidths(calls: Pick<TraceStep, "latencyMs">[]): number[] {
  const max = Math.max(1, ...calls.map((c) => c.latencyMs ?? 0));
  return calls.map((c) => (c.latencyMs === null ? 0 : Math.max(1, (100 * c.latencyMs) / max)));
}
