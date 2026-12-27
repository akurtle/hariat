/**
 * The traveller's own notes in the planner (capability H, DECISIONS 57). Code looks them up for
 * the places a search returned and gives each an id for the conversation ("n1"). The model
 * cites the id; code checks it was really sent, and draws the citation from the note itself.
 */
import type { NoteCitation, PlaceNote, PlanPlace } from "@hariat/shared";
import type { PlannerSession } from "./session";

/** A note the model has been sent, under its id. */
export type SeenNote = PlaceNote & { id: string };

/** Gives a note its id. The same note keeps it; a rewritten one is a new note. */
export function noteSeen(session: PlannerSession, note: PlaceNote): SeenNote {
  const known = session.placeNotes.find(
    (n) => n.placeId === note.placeId && n.text === note.text && n.updatedAt === note.updatedAt,
  );
  if (known) return known;
  const seen = { ...note, id: `n${session.placeNotes.length + 1}` };
  session.placeNotes.push(seen);
  return seen;
}

/** What the model is sent. Text goes under its own key: data, and no evidence for numbers. */
export const noteForModel = (n: SeenNote) => ({
  id: n.id,
  written: n.updatedAt.slice(0, 10),
  may_be_out_of_date: n.stale,
  text: n.text,
});

/** "[n1]", or "[n1, n2]", with the space before it. */
const MARKER = /\s*\[\s*(n\d+(?:\s*,\s*n\d+)*)\s*\]/gi;
const idsIn = (list: string) => list.toLowerCase().split(/\s*,\s*/);

export interface CitedReply {
  /** The reply with each marker as the number of its citation: "[1]". */
  reply: string;
  /** The notes the reply cites, in order. */
  cited: SeenNote[];
  /** It cites a note the model was never sent. */
  unknown: boolean;
}

export function readCitations(session: PlannerSession, text: string): CitedReply {
  const cited: SeenNote[] = [];
  let unknown = false;
  const reply = text.replace(MARKER, (_, list: string) =>
    idsIn(list)
      .map((id) => {
        const note = session.placeNotes.find((n) => n.id === id);
        if (!note) {
          unknown = true;
          return "";
        }
        if (!cited.includes(note)) cited.push(note);
        return ` [${cited.indexOf(note) + 1}]`;
      })
      .join(""),
  );
  return { reply, cited, unknown };
}

/** The question of a clarification has no citations under it, so its markers go. */
export const withoutMarkers = (text: string) => text.replace(MARKER, "");

/**
 * What's shown under the answer: the notes it cites, then those about the proposed places,
 * so a note that counted is seen even if the model didn't say so.
 */
export function citationsOf(
  session: PlannerSession,
  cited: SeenNote[],
  stops: PlanPlace[] = [],
): NoteCitation[] {
  const about = stops.flatMap((s) => {
    const note = session.placeNotes.findLast((n) => n.placeId === s.providerId);
    return note ? [note] : [];
  });
  return [...new Set([...cited, ...about])].map(({ placeName, text, updatedAt, stale }) => ({
    placeName,
    text,
    updatedAt,
    stale,
  }));
}
