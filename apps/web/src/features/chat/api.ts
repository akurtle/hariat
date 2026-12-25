import type {
  ConfirmResponse,
  PlanRequest,
  PlanResponse,
  ProposalAction,
  TripProposal,
} from "@hariat/shared";
import { config } from "@/config/env";
import { postJson } from "@/lib/http";

export function sendPlan(body: PlanRequest): Promise<PlanResponse> {
  return postJson<PlanResponse>("/api/plan", body, { timeoutMs: config.chatTimeoutMs });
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
    timeoutMs: 10_000,
    service: "the server",
    headers: { "Idempotency-Key": idempotencyKey },
  });
}

export async function rejectProposal(id: string, body: ProposalAction): Promise<TripProposal> {
  const res = await postJson<{ proposal: TripProposal }>(`/api/plan/proposals/${id}/reject`, body, {
    timeoutMs: 10_000,
    service: "the server",
  });
  return res.proposal;
}
