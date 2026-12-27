import { useEffect, useRef } from "react";
import { DrivingLock } from "@/features/voice/components/DrivingLock";
import { VoiceNotice } from "@/features/voice/components/VoiceNotice";
import type { Driving } from "@/features/voice/useDriving";
import type { Voice } from "@/features/voice/useVoice";
import type { ChatState } from "../useChat";
import { Answer } from "./Answer";
import { Composer } from "./Composer";
import { TypingIndicator } from "./TypingIndicator";
import { Welcome } from "./Welcome";
import "../chat.css";

interface Props {
  chat: ChatState;
  /** Opens the Directions form filled in with these searches (the AI fallback). */
  onPrefill: (queries: string[]) => void;
  /** Opens the Trips tab (after a trip is saved). */
  onOpenTrips: () => void;
  /** Set while the conversation changes a trip under way: its title and the next stop. */
  changing?: { title: string; nextStop: string } | null;
  voice: Voice;
  driving: Driving;
}

/** The planner conversation: thread of messages and answers, then the message box. */
export function ChatView({ chat, onPrefill, onOpenTrips, changing, voice, driving }: Props) {
  const { turns, pending } = chat;
  const threadRef = useRef<HTMLDivElement>(null);

  // Keep the newest message in view.
  useEffect(() => {
    const el = threadRef.current;
    el?.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [turns.length, pending]);

  return (
    <div className="chat">
      {changing && (
        <div className="chat__changing">
          <p>
            Changing <strong>{changing.title}</strong>. Next stop: {changing.nextStop}.
          </p>
          <button type="button" className="text-button" onClick={onOpenTrips}>
            Back to the trip
          </button>
        </div>
      )}
      {!changing && turns.length > 0 && (
        <div className="chat__toolbar">
          <button type="button" className="text-button" onClick={chat.clear}>
            New trip
          </button>
        </div>
      )}

      <div className="thread" ref={threadRef} aria-live="polite">
        {turns.length === 0 ? (
          changing ? (
            <p className="bubble bubble--hint">
              Say what to change, like “skip the next stop” or “add gas on the way”. Your trip stays
              as it is until you confirm.
            </p>
          ) : (
            <Welcome onPick={(text) => void chat.send(text)} />
          )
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
                    onChoose={(text) => void chat.send(text)}
                    locating={chat.locating}
                    locationAccess={chat.locationAccess}
                    onShareLocation={() => void chat.shareLocation()}
                    proposalState={chat.proposalState}
                    routeChoice={chat.routeChoice}
                    onChooseRoute={chat.chooseRoute}
                    onConfirm={(p) => void chat.confirm(p)}
                    onReject={(p) => void chat.reject(p)}
                    offerState={(p) => chat.offerState(turn.id, p.key)}
                    onSavePreference={(p) => void chat.savePreference(turn.id, p)}
                    onDismissPreference={(p) => chat.dismissPreference(turn.id, p.key)}
                    onPrefill={onPrefill}
                    onOpenTrips={onOpenTrips}
                  />
                );
            }
          })
        )}
        {pending && <TypingIndicator progress={chat.progress} />}
      </div>

      <VoiceNotice voice={voice} />
      {driving.locked ? (
        <DrivingLock voice={voice} pending={pending} onPassenger={driving.imPassenger} />
      ) : (
        <Composer
          placeholder={changing ? "Change this trip…" : "Plan a trip…"}
          value={chat.input}
          disabled={pending}
          onChange={chat.setInput}
          onSubmit={(text) => void chat.send(text)}
          voice={voice}
        />
      )}
    </div>
  );
}
