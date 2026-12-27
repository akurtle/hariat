/** Text to speech with the browser's own voices. Speaks one thing at a time. */
export interface Speaker {
  /** Resolves when it has finished, was stopped, or couldn't speak: the text is on screen. */
  say: (text: string, lang: string) => Promise<void>;
  stop: () => void;
}

export function createSpeaker(
  synth: SpeechSynthesis | undefined = globalThis.speechSynthesis,
): Speaker {
  return {
    say: (text, lang) =>
      new Promise((done) => {
        if (!synth || !text) return done();
        synth.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.lang = lang;
        u.onend = () => done();
        u.onerror = () => done();
        synth.speak(u);
      }),
    stop: () => synth?.cancel(),
  };
}
