import { CHAT_LIMITS } from "@hariat/shared";
import type { FormEvent } from "react";

interface Props {
  placeholder: string;
  value: string;
  /** True while a request is in flight. */
  disabled: boolean;
  onChange: (value: string) => void;
  onSubmit: (text: string) => void;
}

/** The message box and send button. */
export function Composer({ placeholder, value, disabled, onChange, onSubmit }: Props) {
  const text = value.trim();

  function submit(e: FormEvent) {
    e.preventDefault();
    if (text && !disabled) onSubmit(text);
  }

  return (
    <form className="composer" onSubmit={submit}>
      <input
        className="composer__input"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        maxLength={CHAT_LIMITS.messageMaxChars}
        aria-label="Message"
        autoFocus
      />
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
