import type { TripProposal } from "@hariat/shared";

/** What a change to a trip under way does to its stops, one line each. */
export function changeLines(change: NonNullable<TripProposal["change"]>): string[] {
  const lines = [
    ...change.added.map((name) => `Adds ${name}`),
    ...change.removed.map((name) => `Drops ${name}`),
    ...(change.reordered ? ["Visits the other stops in a different order"] : []),
  ];
  return lines.length > 0 ? lines : ["Same stops, planned again from where you are"];
}
