/** "Last used 3 Dec" for a preference, or that no trip has used it yet. */
export function lastUsed(at: string | null | undefined): string {
  if (!at) return "Not used in a trip yet";
  const day = new Date(at);
  const sameYear = day.getFullYear() === new Date().getFullYear();
  return `Last used ${day.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(!sameYear && { year: "numeric" }),
  })}`;
}
