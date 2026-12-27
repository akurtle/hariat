import { CHAT_LIMITS } from "@hariat/shared";
import type { FormEvent } from "react";
import { MicButton } from "@/features/voice/components/MicButton";
import type { Voice } from "@/features/voice/useVoice";

interface Props {
  placeholder: string;
  value: string;
  /** True while a request is in flight. */
  disabled: boolean;
  onChange: (value: string) => void;
  onSubmit: (text: string) => void;
  voice: Voice;
}

/** The message box and send button. */
export function Composer({ placeholder, value, disabled, onChange, onSubmit, voice }: Props) {
  const text = value.trim();
  const listening = voice.status === "listening";

  function submit(e: FormEvent) {
    e.preventDefault();
    if (text && !disabled) onSubmit(text);
  }

  return (
    <form className="composer" onSubmit={submit}>
      <input
        className="composer__input"
        value={listening ? voice.interim : value}
        readOnly={listening}
        onChange={(e) => onChange(e.target.value)}
        placeholder={listening ? "Listening…" : placeholder}
        maxLength={CHAT_LIMITS.messageMaxChars}
        aria-label="Message"
        autoFocus
      />
      <MicButton voice={voice} disabled={disabled} />
      <button
        type="submit"
        className="composer__send"
        disabled={!text || disabled}
        aria-label="Send"
      >
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <path d="M10 16V4M4.5 9.5 10 4l5.5 5.5" />
        </svg>
      </button>
    </form>
  );
}
