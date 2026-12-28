import { PLACE_NOTE_LIMITS } from "@hariat/shared";
import { useState } from "react";
import type { NotesState } from "../useNotes";
import "../notes.css";

/** The note about one stop of a saved trip: read it, write it, change it or delete it. */
export function StopNote({
  placeId,
  placeName,
  state,
}: {
  placeId: string;
  placeName: string;
  state: NotesState;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  if (!state.notes) return null;
  const note = state.notes.find((n) => n.placeId === placeId);

  if (draft === null) {
    return (
      <span className="stop-note">
        {note && <span className="stop-note__text">Your note: “{note.text}”</span>}
        <button
          type="button"
          className="text-button stop-note__button"
          aria-label={`${note ? "Edit" : "Add a"} note on ${placeName}`}
          onClick={() => setDraft(note?.text ?? "")}
        >
          {note ? "Edit note" : "Add a note"}
        </button>
      </span>
    );
  }

  const text = draft.trim();
  const close = (done: boolean) => {
    if (done) setDraft(null);
  };
  return (
    <form
      className="stop-note"
      onSubmit={(e) => {
        e.preventDefault();
        if (text) void state.save(placeId, placeName, text).then(close);
      }}
    >
      <textarea
        className="stop-note__input"
        aria-label={`Your note on ${placeName}`}
        placeholder="Quiet in the mornings. Park at the back."
        rows={2}
        maxLength={PLACE_NOTE_LIMITS.textMaxChars}
        value={draft}
        autoFocus
        onChange={(e) => setDraft(e.target.value)}
      />
      <span className="stop-note__actions">
        <button type="submit" className="chip" disabled={state.busy || !text}>
          Save note
        </button>
        <button
          type="button"
          className="text-button"
          disabled={state.busy}
          onClick={() => setDraft(null)}
        >
          Cancel
        </button>
        {note && (
          <button
            type="button"
            className="text-button stop-note__delete"
            disabled={state.busy}
            onClick={() => void state.remove(placeId).then(close)}
          >
            Delete note
          </button>
        )}
      </span>
      {state.error && <span className="notice notice--error">{state.error}</span>}
    </form>
  );
}
