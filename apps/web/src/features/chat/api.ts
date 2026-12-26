import type {
  ConfirmResponse,
  PlanRequest,
  PlanResponse,
  PlanStreamEvent,
  ProposalAction,
  TripProposal,
} from "@hariat/shared";
import { config } from "@/config/env";
import { HttpError, postJson, postStream } from "@/lib/http";

export type PlanProgress = Extract<PlanStreamEvent, { type: "start" | "step" }>;

/**
 * Sends one planner message and streams the turn: `onProgress` hears each model
 * and tool call as it starts and ends, and the promise resolves with the answer.
 */
export async function sendPlan(
  body: PlanRequest,
  onProgress: (event: PlanProgress) => void = () => {},
  signal?: AbortSignal,
): Promise<PlanResponse> {
  let response: PlanResponse | undefined;
  await postStream(
    "/api/plan",
    body,
    (line) => {
      const event = line as PlanStreamEvent | PlanResponse;
      // A server without streaming answers with the response itself.
      if (!("type" in event)) response = event;
      else if (event.type === "done") response = event.response;
      else if (event.type === "error") throw new HttpError(event.error, event.status);
      else onProgress(event);
    },
    { timeoutMs: config.chatTimeoutMs, ...(signal && { signal }) },
  );
  if (!response) throw new HttpError("The assistant stopped before answering. Try again.");
  return response;
}

/**
 * Saves a proposed trip. Send the same idempotencyKey when retrying the same
 * confirm: the server then answers with the trip it already saved instead of
 * saving a second one.
 */
export function confirmProposal(
  id: string,
  body: ProposalAction,
  idempotencyKey: string,
): Promise<ConfirmResponse> {
  return postJson<ConfirmResponse>(`/api/plan/proposals/${id}/confirm`, body, {
    timeoutMs: config.confirmTimeoutMs,
    service: "the server",
    headers: { "Idempotency-Key": idempotencyKey },
  });
}

export async function rejectProposal(id: string, body: ProposalAction): Promise<TripProposal> {
  const res = await postJson<{ proposal: TripProposal }>(`/api/plan/proposals/${id}/reject`, body, {
    timeoutMs: config.confirmTimeoutMs,
    service: "the server",
  });
  return res.proposal;
}
