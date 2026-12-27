import type { Voice } from "../useVoice";
import { MicButton } from "./MicButton";
import "../voice.css";

interface Props {
  voice: Voice;
  /** A message is being answered. */
  pending: boolean;
  onPassenger: () => void;
}

/** Stands in for the text boxes while the car is moving. */
export function DrivingLock({ voice, pending, onPassenger }: Props) {
  return (
    <section className="driving-lock" aria-label="Typing is locked while moving">
      <p className="driving-lock__text">
        {voice.status === "listening" && voice.interim
          ? voice.interim
          : voice.supported
            ? "Typing is locked while you're moving. Pull over to type, or speak."
            : "Typing is locked while you're moving. Pull over to type."}
      </p>
      <div className="driving-lock__actions">
        <MicButton voice={voice} disabled={pending} large />
        <button type="button" className="text-button" onClick={onPassenger}>
          I'm a passenger
        </button>
      </div>
    </section>
  );
}
