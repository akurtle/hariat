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

export function confirmProposal(id: string, body: ProposalAction): Promise<ConfirmResponse> {
  return postJson<ConfirmResponse>(`/api/plan/proposals/${id}/confirm`, body, {
    timeoutMs: 10_000,
    service: "the server",
  });
}

export async function rejectProposal(id: string, body: ProposalAction): Promise<TripProposal> {
  const res = await postJson<{ proposal: TripProposal }>(`/api/plan/proposals/${id}/reject`, body, {
    timeoutMs: 10_000,
    service: "the server",
  });
  return res.proposal;
}
