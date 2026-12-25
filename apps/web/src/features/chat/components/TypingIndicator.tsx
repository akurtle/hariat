import type { Progress } from "../progress";

/** Three bouncing dots while the assistant works, with what it's doing when that's known. */
export function TypingIndicator({ progress }: { progress?: Progress | null }) {
  const label = progress ? `${progress.activity}…` : "Searching";
  return (
    <div className="typing" role="status" aria-label={label}>
      <span className="typing__dots" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
      {progress && (
        <span className="typing__activity">
          {progress.activity}…
          {progress.done > 0 && (
            <span className="typing__count">
              {" "}
              · {progress.done} step{progress.done === 1 ? "" : "s"} done
              {progress.failed > 0 && `, ${progress.failed} failed`}
            </span>
          )}
        </span>
      )}
    </div>
  );
}
