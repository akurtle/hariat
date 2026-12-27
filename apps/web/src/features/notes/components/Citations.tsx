import type { NoteCitation } from "@hariat/shared";
import { writtenOn } from "../format";
import "../notes.css";

/** The traveller's own notes behind an answer. "[1]" in the reply is the first. */
export function Citations({ notes }: { notes: NoteCitation[] }) {
  return (
    <section className="citations" aria-label="From your notes">
      <h3 className="citations__title">From your notes</h3>
      <ol className="citations__list">
        {notes.map((n, i) => (
          <li key={i}>
            <strong>{n.placeName}</strong>: “{n.text}”
            <span className="citations__date">
              {writtenOn(n.updatedAt)}
              {n.stale && " · may be out of date"}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
