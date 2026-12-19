import { useEffect, useRef, type Ref } from "react";
import { Brand } from "@/components/Brand";
import type { ChatState } from "../useChat";
import { Answer } from "./Answer";
import { Composer } from "./Composer";
import { TypingIndicator } from "./TypingIndicator";
import { Welcome } from "./Welcome";
import "../chat.css";

interface Props {
  chat: ChatState;
  /** The map measures the panel so pins never sit underneath it. */
  panelRef: Ref<HTMLElement>;
}

export function ChatPanel({ chat, panelRef }: Props) {
  const { turns, pending } = chat;
  const threadRef = useRef<HTMLDivElement>(null);

  // Keep the newest message in view.
  useEffect(() => {
    const el = threadRef.current;
    el?.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [turns.length, pending]);

  return (
    <aside ref={panelRef} className="panel" aria-label="Trip assistant">
      <header className="panel__header">
        <Brand />
        {turns.length > 0 && (
          <button type="button" className="text-button" onClick={chat.clear}>
            New search
          </button>
        )}
      </header>

      <div className="thread" ref={threadRef} aria-live="polite">
        {turns.length === 0 ? (
          <Welcome onPick={chat.send} />
        ) : (
          turns.map((turn) => {
            switch (turn.role) {
              case "user":
                return (
                  <p key={turn.id} className="bubble">
                    {turn.text}
                  </p>
                );
              case "error":
                return (
                  <p key={turn.id} className="notice notice--error">
                    {turn.text}
                  </p>
                );
              case "assistant":
                return (
                  <Answer
                    key={turn.id}
                    response={turn.response}
                    isActive={turn.id === chat.activeId}
                    selectedKey={chat.selectedKey}
                    onSelect={(pinKey) => chat.select(turn.id, pinKey)}
                  />
                );
            }
          })
        )}
        {pending && <TypingIndicator />}
      </div>

      <Composer
        value={chat.input}
        disabled={pending}
        onChange={chat.setInput}
        onSubmit={chat.send}
      />
    </aside>
  );
}
