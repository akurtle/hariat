import type { ChatResponse } from "@hariat/shared";
import { stopColor, toPins } from "@/features/places/pins";
import { sourceLabel } from "../sourceLabel";
import { ResultList } from "./ResultList";

interface Props {
  response: ChatResponse;
  /** Whether this answer's places are the ones on the map. */
  isActive: boolean;
  selectedKey: string | null;
  onSelect: (pinKey: string) => void;
}

/** The assistant's reply, results grouped by stop, and where they came from. */
export function Answer({ response, isActive, selectedKey, onSelect }: Props) {
  const pins = toPins(response);
  const multiStop = response.groups.length > 1;

  return (
    <div className={`answer${isActive ? "" : " answer--past"}`}>
      <p className="answer__reply">{response.reply}</p>

      {response.groups.map((group, gi) => (
        <section key={gi} className="stop">
          {multiStop && (
            <h2 className="stop__title">
              <span className="stop__swatch" style={{ background: stopColor(gi) }} />
              Stop {gi + 1}: {group.query}
            </h2>
          )}
          {group.failed ? (
            <p className="notice">Search isn’t responding. Try again in a moment.</p>
          ) : group.places.length === 0 ? (
            <p className="notice">
              Nothing found for “{group.query}” near here. Try adding a street or neighbourhood.
            </p>
          ) : (
            <ResultList
              pins={pins.filter((p) => p.groupIndex === gi)}
              selectedKey={isActive ? selectedKey : null}
              onSelect={onSelect}
            />
          )}
        </section>
      ))}

      <p className="source">
        <span className={`source__dot source__dot--${response.source}`} />
        {sourceLabel(response)}
      </p>
    </div>
  );
}
