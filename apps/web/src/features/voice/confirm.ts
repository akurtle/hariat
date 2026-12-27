import type { Heard } from "./recognizer";

const YES = [
  "confirm",
  "yes",
  "yes confirm",
  "confirm it",
  "yes confirm it",
  "confirm and save",
  "confirm the change",
  "yes please",
];
const NO = ["cancel", "no", "no cancel", "cancel it", "reject", "reject it", "no thanks"];

export type Answer = "yes" | "no" | "unclear" | null;

/**
 * Whether the traveller confirmed the trip just read out. Code decides this, never the model:
 * only these exact phrases count, so "don't confirm" and "confirm, but skip the gas" don't.
 * A yes also has to be heard clearly. Null when it's something else: a message for the planner.
 */
export function answerIn({ text, confidence }: Heard, minConfidence: number): Answer {
  const said = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}' ]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (NO.includes(said)) return "no";
  if (!YES.includes(said)) return null;
  return confidence !== null && confidence >= minConfidence ? "yes" : "unclear";
}
