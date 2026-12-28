import type { PlaceNote, PlaceNoteList, PlaceNoteUpdate } from "@hariat/shared";
import { config } from "@/config/env";
import { requestJson } from "@/lib/http";

// Quick database calls, like saved trips.
const opts = { timeoutMs: config.trips.timeoutMs, service: "your notes" };
const pathOf = (placeId: string) => `/api/place-notes/${encodeURIComponent(placeId)}`;

export const listNotes = () =>
  requestJson<PlaceNoteList>("GET", "/api/place-notes", undefined, opts);

export const saveNote = (placeId: string, note: PlaceNoteUpdate) =>
  requestJson<PlaceNote>("PUT", pathOf(placeId), note, opts);

export const deleteNote = (placeId: string) =>
  requestJson<void>("DELETE", pathOf(placeId), undefined, opts);

export const deleteAllNotes = () =>
  requestJson<{ deleted: number }>("DELETE", "/api/place-notes", undefined, opts);
