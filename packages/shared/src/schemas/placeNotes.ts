import { z } from "zod";

/**
 * The traveller's own notes about places ("quiet in the mornings"), capability H. One per
 * place, written by them in the app. The planner sees a note only when a search returns its
 * place, and anything it says from one is shown with the note itself.
 */
export const PLACE_NOTE_LIMITS = {
  textMaxChars: 300,
  /** Notes one person can keep. */
  perUserMax: 200,
  bodyMaxBytes: 4096,
  /** Older than this, a note is marked as possibly out of date. */
  staleAfterDays: 365,
} as const;

/** The provider's own id for a place, as saved with a trip's stops. */
export const PlaceId = z.string().trim().min(1).max(255);

/** `PUT /api/place-notes/:placeId` body. */
export const PlaceNoteUpdate = z
  .object({
    placeName: z.string().trim().min(1).max(200),
    text: z.string().trim().min(1).max(PLACE_NOTE_LIMITS.textMaxChars),
  })
  .strict();
export type PlaceNoteUpdate = z.infer<typeof PlaceNoteUpdate>;

export interface PlaceNote {
  placeId: string;
  placeName: string;
  text: string;
  updatedAt: string;
  /** Written more than PLACE_NOTE_LIMITS.staleAfterDays ago. Worked out by the server. */
  stale: boolean;
}

/** A note shown under an answer, straight from the note: the reply's "[1]" is the first. */
export type NoteCitation = Omit<PlaceNote, "placeId">;

/** `GET /api/place-notes`, newest first. */
export interface PlaceNoteList {
  notes: PlaceNote[];
}

export function isStaleNote(updatedAt: string, now: Date): boolean {
  return now.getTime() - Date.parse(updatedAt) > PLACE_NOTE_LIMITS.staleAfterDays * 86_400_000;
}
