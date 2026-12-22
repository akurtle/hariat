import type { PlanResponse } from "@hariat/shared";

/** One entry in the conversation thread. */
export type Turn =
  | { id: string; role: "user"; text: string }
  | { id: string; role: "assistant"; response: PlanResponse }
  | { id: string; role: "error"; text: string };
