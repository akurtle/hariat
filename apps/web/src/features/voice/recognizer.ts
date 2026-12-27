/**
 * Speech to text with the browser's own Web Speech API. Chrome sends the audio to Google;
 * this app never receives, sends or stores it, only the text that comes back.
 */

export interface Heard {
  text: string;
  /** 0 to 1; null when the browser gives none (it reports 0). */
  confidence: number | null;
}

export type VoiceErrorKind = "denied" | "nothing" | "no_microphone" | "offline" | "failed";

export interface ListenHandlers {
  /** The words so far, while still speaking. */
  onInterim: (text: string) => void;
  onHeard: (heard: Heard) => void;
  onError: (kind: VoiceErrorKind) => void;
  /** Always last, after a result, an error or a stop. */
  onEnd: () => void;
}

/** The parts of SpeechRecognition used here; not in every version of the DOM types. */
interface Recognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((e: ResultEvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}
interface ResultEvent {
  results: ArrayLike<ArrayLike<{ transcript: string; confidence: number }> & { isFinal: boolean }>;
}
type RecognitionClass = new () => Recognition;

function recognitionClass(): RecognitionClass | undefined {
  const w = globalThis as unknown as {
    SpeechRecognition?: RecognitionClass;
    webkitSpeechRecognition?: RecognitionClass;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

export const canListen = () => recognitionClass() !== undefined;

const KINDS: Record<string, VoiceErrorKind> = {
  "not-allowed": "denied",
  "service-not-allowed": "denied",
  "no-speech": "nothing",
  "audio-capture": "no_microphone",
  network: "offline",
};

export const VOICE_ERROR: Record<VoiceErrorKind, string> = {
  denied:
    "The microphone is off for this site. Type instead, or allow it in your browser settings.",
  nothing: "I didn't catch that. Tap the microphone and try again.",
  no_microphone: "No microphone found. Type instead.",
  offline: "Speech recognition isn't reachable right now. Type instead.",
  failed: "Listening didn't work. Try again, or type instead.",
};

/** Listens for one utterance; the browser decides when it has ended. Returns how to stop. */
export function listen(
  lang: string,
  h: ListenHandlers,
): { finish: () => void; cancel: () => void } {
  const Recognition = recognitionClass();
  if (!Recognition) {
    h.onError("failed");
    h.onEnd();
    return { finish: () => {}, cancel: () => {} };
  }
  const r = new Recognition();
  r.lang = lang;
  r.interimResults = true;
  r.continuous = false;
  r.maxAlternatives = 1;
  let settled = false;
  let cancelled = false;
  r.onresult = (e) => {
    if (settled || cancelled) return;
    const results = Array.from(e.results);
    const text = results
      .map((x) => x[0]?.transcript ?? "")
      .join("")
      .trim();
    if (!results.every((x) => x.isFinal)) return h.onInterim(text);
    settled = true;
    const confidence = Math.min(...results.map((x) => x[0]?.confidence ?? 0));
    if (text) h.onHeard({ text, confidence: confidence || null });
    else h.onError("nothing");
  };
  r.onerror = ({ error }) => {
    if (settled || cancelled || error === "aborted") return;
    settled = true;
    h.onError(KINDS[error] ?? "failed");
  };
  r.onend = () => {
    if (cancelled) return;
    if (!settled) h.onError("nothing");
    settled = true;
    h.onEnd();
  };
  try {
    r.start();
  } catch {
    settled = true;
    h.onError("failed");
    h.onEnd();
  }
  return {
    finish: () => r.stop(),
    cancel: () => {
      cancelled = true;
      r.abort();
    },
  };
}
