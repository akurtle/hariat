import type { Voice } from "../useVoice";
import "../voice.css";

const LABEL = {
  idle: "Speak",
  listening: "Stop listening",
  speaking: "Stop reading",
} as const;

/** Push to talk. While a reply is read out, it stops the reading. */
export function MicButton({
  voice,
  disabled,
  large,
}: {
  voice: Voice;
  disabled: boolean;
  large?: boolean;
}) {
  if (!voice.supported) return null;
  return (
    <button
      type="button"
      className={`mic mic--${voice.status}${large ? " mic--large" : ""}`}
      aria-label={LABEL[voice.status]}
      disabled={disabled && voice.status === "idle"}
      onClick={voice.press}
    >
      <svg viewBox="0 0 20 20" aria-hidden="true">
        {voice.status === "speaking" ? (
          <path d="M6 6h8v8H6z" />
        ) : (
          <path d="M10 3a2 2 0 0 1 2 2v5a2 2 0 0 1-4 0V5a2 2 0 0 1 2-2ZM5 9.5a5 5 0 0 0 10 0M10 14.5V17" />
        )}
      </svg>
      {large && <span>{LABEL[voice.status]}</span>}
    </button>
  );
}
