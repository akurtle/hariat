/** "3 Nov 2026": always with the year, since a note's age is the point. */
export const writtenOn = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
