import {
  isStaleNote,
  PLACE_NOTE_LIMITS,
  type PlaceNote,
  type PlaceNoteUpdate,
} from "@hariat/shared";
import { and, count, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "../db/client";
import { placeNotes } from "../db/schema";

/** One user's notes about places (DECISIONS 17). Postgres in the app; a fake in tests. */
export interface PlaceNoteStore {
  /** Newest first. */
  list(): Promise<PlaceNote[]>;
  /** The notes there are about these places. */
  about(placeIds: string[]): Promise<PlaceNote[]>;
  /** Writes or replaces the note about a place. "full": no room for one more. */
  set(placeId: string, note: PlaceNoteUpdate): Promise<PlaceNote | "full">;
  /** True if there was one to delete. */
  remove(placeId: string): Promise<boolean>;
  /** How many were deleted. */
  clear(): Promise<number>;
}

const columns = {
  placeId: placeNotes.placeId,
  placeName: placeNotes.placeName,
  text: placeNotes.text,
  updatedAt: placeNotes.updatedAt,
};

export function createDbPlaceNoteStore(db: Db, owner: string): PlaceNoteStore {
  const mine = eq(placeNotes.userId, owner);
  const read = (row: Omit<PlaceNote, "updatedAt" | "stale"> & { updatedAt: Date }): PlaceNote => {
    const updatedAt = row.updatedAt.toISOString();
    return { ...row, updatedAt, stale: isStaleNote(updatedAt, new Date()) };
  };
  return {
    async list() {
      const rows = await db
        .select(columns)
        .from(placeNotes)
        .where(mine)
        .orderBy(desc(placeNotes.updatedAt));
      return rows.map(read);
    },

    async about(placeIds) {
      if (!placeIds.length) return [];
      const rows = await db
        .select(columns)
        .from(placeNotes)
        .where(and(mine, inArray(placeNotes.placeId, placeIds)));
      return rows.map(read);
    },

    async set(placeId, { placeName, text }) {
      const changed = { placeName, text, updatedAt: new Date() };
      const [updated] = await db
        .update(placeNotes)
        .set(changed)
        .where(and(mine, eq(placeNotes.placeId, placeId)))
        .returning(columns);
      if (updated) return read(updated);
      // Two new notes at once could go one over: a tidy limit, not a guarantee.
      const [kept] = await db.select({ n: count() }).from(placeNotes).where(mine);
      if ((kept?.n ?? 0) >= PLACE_NOTE_LIMITS.perUserMax) return "full";
      const [row] = await db
        .insert(placeNotes)
        .values({ userId: owner, placeId, ...changed })
        .onConflictDoUpdate({ target: [placeNotes.userId, placeNotes.placeId], set: changed })
        .returning(columns);
      return read(row!);
    },

    async remove(placeId) {
      const deleted = await db
        .delete(placeNotes)
        .where(and(mine, eq(placeNotes.placeId, placeId)))
        .returning({ placeId: placeNotes.placeId });
      return deleted.length > 0;
    },

    async clear() {
      const deleted = await db
        .delete(placeNotes)
        .where(mine)
        .returning({ placeId: placeNotes.placeId });
      return deleted.length;
    },
  };
}
