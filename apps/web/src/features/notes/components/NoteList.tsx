import { writtenOn } from "../format";
import { useNotes } from "../useNotes";
import "../notes.css";

/** Every note the traveller has, to look through and delete. Notes are written on a saved trip. */
export function NoteList() {
  const { notes, error, busy, remove, removeAll } = useNotes();
  return (
    <section className="note-list" aria-label="Your notes on places">
      <h2 className="prefs__heading">Your notes on places</h2>
      <p className="prefs__intro">
        Add one to a stop of a saved trip. When a search finds that place again, the AI planner is
        sent your note and can use it: “a quiet café”. Notes are only for you.
      </p>
      {error && <p className="notice notice--error">{error}</p>}
      {notes?.length === 0 && <p className="prefs__intro">You haven't written any yet.</p>}
      {notes && notes.length > 0 && (
        <>
          <ul className="note-list__items">
            {notes.map((n) => (
              <li key={n.placeId} className="note-list__item">
                <span className="note-list__text">
                  <strong>{n.placeName}</strong>
                  <span>{n.text}</span>
                  <span className="citations__date">
                    {writtenOn(n.updatedAt)}
                    {n.stale && " · may be out of date"}
                  </span>
                </span>
                <button
                  type="button"
                  className="text-button"
                  aria-label={`Delete the note on ${n.placeName}`}
                  disabled={busy}
                  onClick={() => void remove(n.placeId)}
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="text-button prefs__clear"
            disabled={busy}
            onClick={() => {
              if (window.confirm("Delete all your notes?")) void removeAll();
            }}
          >
            Delete all notes
          </button>
        </>
      )}
    </section>
  );
}
