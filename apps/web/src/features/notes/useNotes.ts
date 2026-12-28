import type { PlaceNote } from "@hariat/shared";
import { useCallback, useEffect, useState } from "react";
import { deleteAllNotes, deleteNote, listNotes, saveNote } from "./api";

export interface NotesState {
  /** Null until loaded. */
  notes: PlaceNote[] | null;
  error: string | null;
  busy: boolean;
  /** Each resolves to whether it went through. */
  save: (placeId: string, placeName: string, text: string) => Promise<boolean>;
  remove: (placeId: string) => Promise<boolean>;
  removeAll: () => Promise<boolean>;
}

const message = (err: unknown) => (err instanceof Error ? err.message : "Something went wrong.");

/** The signed-in traveller's notes about places, loaded when the view using it opens. */
export function useNotes(): NotesState {
  const [notes, setNotes] = useState<PlaceNote[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let stale = false;
    listNotes().then(
      (r) => !stale && setNotes(r.notes),
      (err: unknown) => !stale && setError(message(err)),
    );
    return () => {
      stale = true;
    };
  }, []);

  const change = useCallback(async (run: () => Promise<(all: PlaceNote[]) => PlaceNote[]>) => {
    setBusy(true);
    setError(null);
    try {
      const update = await run();
      setNotes((all) => update(all ?? []));
      return true;
    } catch (err) {
      setError(message(err));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  return {
    notes,
    error,
    busy,
    save: (placeId, placeName, text) =>
      change(async () => {
        const note = await saveNote(placeId, { placeName, text });
        return (all) => [note, ...all.filter((n) => n.placeId !== placeId)];
      }),
    remove: (placeId) =>
      change(async () => {
        // Already gone (deleted in another tab) is what was asked for.
        await deleteNote(placeId).catch((err: unknown) => {
          if ((err as { status?: number }).status !== 404) throw err;
        });
        return (all) => all.filter((n) => n.placeId !== placeId);
      }),
    removeAll: () =>
      change(async () => {
        await deleteAllNotes();
        return () => [];
      }),
  };
}
