import type { Voice } from "../useVoice";
import "../voice.css";

/** Under the message box: the one-time question about the speech service, or an error. */
export function VoiceNotice({ voice }: { voice: Voice }) {
  if (voice.asking) {
    return (
      <div className="voice-ask" role="group" aria-label="Use your voice?">
        <p>
          Your browser turns speech into text, and may send the audio to its maker (Chrome sends it
          to Google). Hariat gets only the text.
        </p>
        <div className="voice-ask__actions">
          <button
            type="button"
            className="chip"
            onClick={() => {
              voice.allow();
              voice.press();
            }}
          >
            Use the microphone
          </button>
          <button type="button" className="text-button" onClick={voice.decline}>
            Not now
          </button>
        </div>
      </div>
    );
  }
  return voice.error ? (
    <p className="voice-error" role="status">
      {voice.error}
    </p>
  ) : null;
}
