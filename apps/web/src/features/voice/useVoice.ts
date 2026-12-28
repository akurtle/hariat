import type { PlanResponse, TripProposal } from "@hariat/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { config } from "@/config/env";
import { answerIn } from "./confirm";
import { canListen, listen, VOICE_ERROR, type Heard } from "./recognizer";
import { createSpeaker } from "./speaker";
import { spokenReply } from "./spokenReply";

export type VoiceStatus = "idle" | "listening" | "speaking";

export interface Voice {
  /** The browser can turn speech into text. */
  supported: boolean;
  status: VoiceStatus;
  /** The words so far, while listening. */
  interim: string;
  error: string | null;
  /** Asking once whether to use the browser's speech service, before the first use. */
  asking: boolean;
  allow: () => void;
  decline: () => void;
  /** The microphone button: start listening, finish early, or stop the reply being read. */
  press: () => void;
}

export interface VoiceActions {
  /** Sends a message to the planner; resolves with the answer, or null if there is none. */
  send: (text: string) => Promise<PlanResponse | null>;
  /** Confirms or rejects; resolves with whether it worked. */
  confirm: (p: TripProposal) => Promise<boolean>;
  reject: (p: TripProposal) => Promise<boolean>;
  /** The proposal waiting for an answer, if any. */
  waiting: () => TripProposal | null;
  /** Saving needs an account, and signing in needs the screen. */
  signedIn: boolean;
}

const ALLOWED_KEY = "hariat.voice";
const remembered = () => {
  try {
    return localStorage.getItem(ALLOWED_KEY) === "yes";
  } catch {
    return false; // storage blocked: ask each time
  }
};

/**
 * Push-to-talk: one tap, one utterance, one short spoken reply. A spoken message is an
 * ordinary message to the planner; only "confirm" and "cancel", right after a trip was read
 * out, are handled here (confirm.ts).
 */
export function useVoice(actions: VoiceActions): Voice {
  const [status, setStatus] = useState<VoiceStatus>("idle");
  const [interim, setInterim] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const allowed = useRef(false);
  const speaker = useRef(createSpeaker());
  const session = useRef<ReturnType<typeof listen> | null>(null);
  /** The trip last read out, and when the reading ended. */
  const readOut = useRef<{ id: string; at: number } | null>(null);
  /** Goes up whenever speech is stopped, so an old reply never talks over a new one. */
  const turn = useRef(0);
  const lang = config.voice.lang || navigator.language;

  // Handlers run long after the render that made them: use the current conversation.
  const latest = useRef(actions);
  useEffect(() => {
    latest.current = actions;
  }, [actions]);

  useEffect(() => {
    const s = speaker.current;
    return () => {
      session.current?.cancel();
      s.stop();
    };
  }, []);

  async function say(text: string, mine: number) {
    if (turn.current !== mine) return;
    setStatus("speaking");
    await speaker.current.say(text, lang);
    if (turn.current === mine) setStatus("idle");
  }

  async function readTrip(p: TripProposal, text: string, mine: number) {
    await say(text, mine);
    // Cut off before the end: they haven't heard what they'd be confirming.
    if (turn.current === mine) readOut.current = { id: p.id, at: Date.now() };
  }

  async function heard(h: Heard, mine: number) {
    const { send, confirm, reject, waiting, signedIn } = latest.current;
    const p = waiting();
    const answer = p ? answerIn(h, config.voice.confirmConfidence) : null;
    if (p && answer) {
      const recent =
        readOut.current?.id === p.id &&
        Date.now() - readOut.current.at < config.voice.confirmWindowMs;
      if (answer === "no") {
        const ok = await reject(p);
        return say(ok ? "Cancelled. Nothing was saved." : "That didn't work.", mine);
      }
      if (answer === "unclear" || !recent) {
        return readTrip(p, `Save ${p.title}? Say confirm or cancel.`, mine);
      }
      if (!signedIn) return say("Sign in first to save it, once you've stopped.", mine);
      const ok = await confirm(p);
      return say(
        ok ? (p.change ? "Your trip is updated." : "Saved.") : "I couldn't save it. Try again.",
        mine,
      );
    }
    const response = await send(h.text);
    if (!response) return say("I couldn't reach the planner. Try again in a moment.", mine);
    const text = spokenReply(response);
    return response.proposal ? readTrip(response.proposal, text, mine) : say(text, mine);
  }

  function start() {
    const mine = ++turn.current;
    speaker.current.stop();
    setError(null);
    setInterim("");
    setStatus("listening");
    session.current = listen(lang, {
      onInterim: setInterim,
      onHeard: (h) => {
        setStatus("idle");
        setInterim("");
        void heard(h, mine);
      },
      onError: (kind) => setError(VOICE_ERROR[kind]),
      onEnd: () => {
        session.current = null;
        setStatus((s) => (s === "listening" ? "idle" : s));
        setInterim("");
      },
    });
  }

  return {
    supported: canListen(),
    status,
    interim,
    error,
    asking,
    allow: useCallback(() => {
      allowed.current = true;
      try {
        localStorage.setItem(ALLOWED_KEY, "yes");
      } catch {
        // Storage blocked: it holds for this visit.
      }
      setAsking(false);
    }, []),
    decline: useCallback(() => setAsking(false), []),
    press: () => {
      if (status === "listening") return session.current?.finish();
      if (status === "speaking") {
        turn.current++;
        speaker.current.stop();
        return setStatus("idle");
      }
      if (!allowed.current && !remembered()) return setAsking(true);
      start();
    },
  };
}
