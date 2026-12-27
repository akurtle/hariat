import { expect, test } from "./app";

/**
 * A stand-in for the browser's speech service: headless Chromium has none. `hear` is what the
 * microphone picks up; `spoken` is what the app says aloud.
 */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    const spoken: string[] = [];
    let current: { onresult?: (e: unknown) => void; onend?: () => void } = {};
    class Recognition {
      start() {
        current = this as typeof current;
      }
      stop() {}
      abort() {}
    }
    w.SpeechRecognition = w.webkitSpeechRecognition = Recognition;
    w.spoken = spoken;
    w.hear = (transcript: string, confidence: number) => {
      const result = Object.assign([{ transcript, confidence }], { isFinal: true });
      current.onresult?.({ results: [result] });
      current.onend?.();
    };
    window.speechSynthesis.cancel = () => {};
    window.speechSynthesis.speak = (u) => {
      spoken.push(u.text);
      setTimeout(() => u.onend?.(new Event("end") as SpeechSynthesisEvent), 50);
    };
  });
});

test("a trip planned by voice: read out, and only a clear no or yes answers it", async ({
  app,
}) => {
  const speak = async (words: string, confidence = 0.95) => {
    await app.getByRole("button", { name: "Speak", exact: true }).click();
    await expect(app.getByRole("button", { name: "Stop listening" })).toBeVisible();
    await app.evaluate(
      ([t, c]) => (window as unknown as { hear: (t: string, c: number) => void }).hear(t, c),
      [words, confidence] as const,
    );
  };
  const lastSpoken = () =>
    app.evaluate(() => (window as unknown as { spoken: string[] }).spoken.at(-1) ?? "");

  // The first time, it says where the audio goes before listening.
  await app.getByRole("button", { name: "Speak", exact: true }).click();
  await expect(app.getByText(/Chrome sends it to Google/)).toBeVisible();
  await app.getByRole("button", { name: "Use the microphone" }).click();
  await app.evaluate(() =>
    (window as unknown as { hear: (t: string, c: number) => void }).hear("from the rooms", 0.95),
  );
  await expect.poll(lastSpoken).toMatch(/^All set\. About \d+ minutes? in all\. Say confirm/);

  await speak("confirm", 0.3);
  await expect.poll(lastSpoken).toMatch(/^Save .+\? Say confirm or cancel\.$/);
  await expect(app.getByRole("button", { name: "Confirm and save" })).toBeVisible();

  // Heard clearly, but nobody is signed in: that needs the screen.
  await speak("confirm");
  await expect.poll(lastSpoken).toMatch(/^Sign in first/);

  await speak("cancel");
  await expect.poll(lastSpoken).toBe("Cancelled. Nothing was saved.");
  await expect(app.getByText(/^Rejected/)).toBeVisible();
});
