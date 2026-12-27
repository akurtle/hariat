import type { PlanResponse } from "@hariat/shared";
import { changeLines } from "@/features/chat/change";
import { formatDuration } from "@/lib/format";

const SENTENCES_MAX = 2;
const OPTIONS_MAX = 3;
/** "St. John's" isn't the end of a sentence. */
const ABBREVIATION = /\b(St|Mt|Ft|Mr|Mrs|Ms|Dr|Ave|Rd|Blvd|No|vs|approx|[A-Z])\.$/;

/** The first sentences of a reply: a driver can't take in a paragraph. */
export function firstSentences(text: string, max = SENTENCES_MAX): string {
  const parts: string[] = [];
  let open = "";
  for (const piece of text
    .replace(/\s+/g, " ")
    .trim()
    .split(/(?<=[.!?])\s/)) {
    open = open ? `${open} ${piece}` : piece;
    if (ABBREVIATION.test(open)) continue;
    parts.push(open);
    open = "";
    if (parts.length === max) break;
  }
  if (open) parts.push(open);
  return parts.join(" ");
}

/**
 * What to say aloud for an answer: the reply (already checked by the server), plus what code
 * adds from the card. Never an address, and never "look at the screen".
 */
export function spokenReply(response: PlanResponse): string {
  const { clarification, proposal, infeasible } = response;
  if (response.source === "fallback") {
    return "I couldn't plan that. Try again in a moment.";
  }
  // "[1]" points at a note on the screen.
  const reply = firstSentences(response.reply.replace(/\s*\[\d+\]/g, ""));
  if (proposal?.status === "pending") {
    const total = proposal.route.durationSeconds + proposal.dwellMinutes * 60;
    const changes = proposal.change ? changeLines(proposal.change).map((l) => `${l}.`) : [];
    return [
      ...(changes.length > 0 ? changes.slice(0, OPTIONS_MAX) : [firstSentences(reply, 1)]),
      `About ${spokenDuration(total)} in all.`,
      "Say confirm or cancel.",
    ].join(" ");
  }
  if (clarification && clarification.options.length > 0) {
    const names = clarification.options.slice(0, OPTIONS_MAX).map((o, i) => `${i + 1}, ${o.name}.`);
    return [reply, ...names].join(" ");
  }
  if (infeasible && infeasible.options.length > 0) {
    const ways = infeasible.options.slice(0, OPTIONS_MAX).map((o) => `${o.label}.`);
    return [reply, ...ways].join(" ");
  }
  return reply;
}

/** "25 min" is read as "25 min": say the words. */
const spokenDuration = (seconds: number) =>
  formatDuration(seconds)
    .replace(/(\d+)\s*h(r|our)?s?\b/, (_, n: string) => `${n} hour${n === "1" ? "" : "s"}`)
    .replace(/(\d+)\s*min\b/, (_, n: string) => `${n} minute${n === "1" ? "" : "s"}`);
