import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type Anthropic from "@anthropic-ai/sdk";
import type {
  ConfirmResponse,
  FallbackReason,
  PlanRequest,
  PlanResponse,
  PlanStep,
  PlanView,
  TripProposal,
} from "@hariat/shared";
import type { Geocoder } from "../chat/geocode";
import { basicParse } from "../chat/parse";
import type { Matrix } from "../routing/matrix";
import type { Router } from "../routing/types";
import { isModelTimeout, type PlannerModel } from "./model";
import { PLANNER_PROMPT_VERSION, PLANNER_SYSTEM } from "./prompt";
import type { PlannerSession, SessionStore } from "./session";
import {
  RETRYABLE,
  runTool,
  TOOL_DEFINITIONS,
  ToolError,
  type ToolContext,
  type ToolSuccess,
} from "./tools";

export type PlannerErrorKind =
  "not_found" | "busy" | "expired" | "already_resolved" | "save_failed";

export class PlannerError extends Error {
  constructor(
    readonly kind: PlannerErrorKind,
    message: string = kind,
  ) {
    super(message);
    this.name = "PlannerError";
  }
}

/** Writes a confirmed trip. Postgres in the app; a fake in tests. */
export type TripSaver = (proposal: TripProposal) => Promise<string>;

/** One redacted row per step: names, outcomes, timings and token counts. No text, no places. */
export interface PlannerTrace {
  traceId: string;
  sessionId: string;
  outcome: "ok" | "clarification" | "proposal" | "infeasible" | "fallback";
  fallbackReason?: string;
  steps: (PlanStep & {
    /** Uncached input tokens; cached ones are counted separately below. */
    tokensIn?: number;
    tokensOut?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    model?: string;
    errorCode?: string;
  })[];
  promptVersion: string;
}
export type PlannerTraceSink = (trace: PlannerTrace) => Promise<void>;

export interface PlannerOptions {
  /** Most model calls in one turn. */
  maxSteps: number;
  /** Longest a single model call may take (the brief's 10 s AI budget). */
  modelTimeoutMs: number;
  /** Longest a whole turn may take, all steps together. */
  turnDeadlineMs: number;
  /** Attempts per tool call for transient failures (1 = no retry). */
  toolAttempts: number;
  toolRetryDelayMs: number;
  proposalTtlMs: number;
  /** Fault injection for demos and tests: fail the first N attempts of a tool, per session. */
  faults: Record<string, number>;
  maxSearches: number;
  /** Trip solver: longest wait for a stop to open, and places compared per category stop. */
  maxWaitMinutes: number;
  maxCandidates: number;
}

export interface PlannerDeps {
  /** Absent when no AI is configured: every turn falls back. */
  model?: PlannerModel;
  sessions: SessionStore;
  /** The planner's place search (Google Places when configured, which knows opening hours). */
  geocode: Geocoder;
  route?: Router;
  /** For optimize_trip; without it the planner can still plan fixed trips. */
  matrix?: Matrix;
  saveTrip?: TripSaver;
  trace?: PlannerTraceSink;
  options: PlannerOptions;
  now?: () => Date;
}

export interface Planner {
  turn(req: PlanRequest): Promise<PlanResponse>;
  confirm(proposalId: string, sessionId: string): Promise<ConfirmResponse>;
  reject(proposalId: string, sessionId: string): Promise<TripProposal>;
}

/** "14:30" on the traveller's clock. */
function localClock(at: Date, utcOffsetMinutes: number): string {
  const d = new Date(at.getTime() + utcOffsetMinutes * 60_000);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const FALLBACK_REPLY: Record<FallbackReason | "deadline" | "step_limit", string> = {
  not_configured:
    "The AI planner isn't set up on this server. I've put what you asked for into the Directions form instead.",
  timeout:
    "The planner took too long to answer. I've put what you asked for into the Directions form.",
  error: "The planner ran into a problem. I've put what you asked for into the Directions form.",
  refusal: "I can't help plan that one. You can still build a route in the Directions form.",
  deadline:
    "Planning took longer than it should, so I stopped. I've put what you asked for into the Directions form.",
  step_limit:
    "I couldn't finish this plan in a reasonable number of steps. I've put what you asked for into the Directions form.",
};

export function createPlanner(deps: PlannerDeps): Planner {
  const { options } = deps;
  const now = deps.now ?? (() => new Date());

  const record = (t: PlannerTrace) => {
    deps.trace?.(t).catch((err: unknown) => {
      console.warn(`planner trace write failed (${(err as Error).name})`);
    });
  };

  /** Runs one tool call with fault injection and a bounded retry on transient errors. */
  async function callTool(
    block: Anthropic.Beta.BetaToolUseBlock,
    ctx: ToolContext,
  ): Promise<{
    result: Anthropic.Beta.BetaToolResultBlockParam;
    step: PlanStep;
    success?: ToolSuccess;
    errorCode?: string;
  }> {
    const started = performance.now();
    let attempts = 0;
    let lastError: ToolError | undefined;
    while (attempts < options.toolAttempts) {
      attempts++;
      try {
        const injected = options.faults[block.name] ?? 0;
        const failedSoFar = ctx.session.faults.get(block.name) ?? 0;
        if (failedSoFar < injected) {
          ctx.session.faults.set(block.name, failedSoFar + 1);
          throw new ToolError("upstream", "Injected failure (FAULT_INJECT) for testing recovery.");
        }
        const success = await runTool(block.name, block.input, ctx);
        return {
          result: {
            type: "tool_result",
            tool_use_id: block.id,
            content: JSON.stringify(success.content),
          },
          step: {
            kind: "tool",
            name: block.name,
            ok: true,
            detail:
              attempts > 1 ? `${success.detail} (after ${attempts} attempts)` : success.detail,
            latencyMs: Math.round(performance.now() - started),
            attempts,
          },
          success,
        };
      } catch (err) {
        if (!(err instanceof ToolError)) throw err;
        lastError = err;
        if (!RETRYABLE.has(err.code)) break;
        if (attempts < options.toolAttempts) await sleep(options.toolRetryDelayMs);
      }
    }
    const error = lastError!;
    return {
      // Errors go back to the model as data, so it can choose how to recover.
      result: {
        type: "tool_result",
        tool_use_id: block.id,
        is_error: true,
        content: JSON.stringify({ error: error.code, message: error.message, attempts }),
      },
      step: {
        kind: "tool",
        name: block.name,
        ok: false,
        detail: `${error.code}${attempts > 1 ? ` after ${attempts} attempts` : ""}`,
        latencyMs: Math.round(performance.now() - started),
        attempts,
      },
      errorCode: error.code,
    };
  }

  function fallback(
    session: PlannerSession,
    message: string,
    reason: keyof typeof FALLBACK_REPLY,
    steps: PlannerTrace["steps"],
    traceId: string,
  ): PlanResponse {
    const { queries } = basicParse(message, { maxSearches: options.maxSearches });
    record({
      traceId,
      sessionId: session.id,
      outcome: "fallback",
      fallbackReason: reason,
      steps,
      promptVersion: PLANNER_PROMPT_VERSION,
    });
    return {
      sessionId: session.id,
      reply: FALLBACK_REPLY[reason],
      source: "fallback",
      fallbackReason: reason,
      steps: steps.map(publicStep),
      prefill: queries,
    };
  }

  async function turn(req: PlanRequest): Promise<PlanResponse> {
    const session = deps.sessions.getOrCreate(req.sessionId);
    const traceId = randomUUID();
    const steps: PlannerTrace["steps"] = [];

    if (!deps.model) return fallback(session, req.message, "not_configured", steps, traceId);
    if (session.busy) throw new PlannerError("busy", "Still working on your last message.");
    session.busy = true;

    const started = performance.now();
    const elapsed = () => performance.now() - started;
    // Everything this turn adds to the conversation; removed again if the turn fails,
    // so a failed turn never leaves half a tool exchange behind.
    const checkpoint = session.messages.length;

    try {
      if (req.here) session.registry.setHere(req.here);
      const context = [
        ...session.notes,
        req.here ? 'The traveller has shared their location: ref "here".' : null,
        // So "by 5" can be read as 17:00. In the message, not the system prompt, to keep it cacheable.
        req.utcOffsetMinutes !== undefined
          ? `The traveller's local time is ${localClock(now(), req.utcOffsetMinutes)}.`
          : null,
      ].filter(Boolean);
      session.messages.push({
        role: "user",
        content: context.length ? `[${context.join(" ")}]\n\n${req.message}` : req.message,
      });

      const ctx: ToolContext = {
        session,
        geocode: deps.geocode,
        route: deps.route,
        matrix: deps.matrix,
        center: req.center,
        // Without the browser's offset, times are read and shown in UTC.
        utcOffsetMinutes: req.utcOffsetMinutes ?? 0,
        maxWaitMinutes: options.maxWaitMinutes,
        maxCandidates: options.maxCandidates,
        proposalTtlMs: options.proposalTtlMs,
        now,
      };

      for (let step = 0; step < options.maxSteps; step++) {
        const remaining = options.turnDeadlineMs - elapsed();
        if (remaining <= 0) {
          session.messages.length = checkpoint;
          return fallback(session, req.message, "deadline", steps, traceId);
        }

        const callStarted = performance.now();
        let response: Anthropic.Beta.BetaMessage;
        try {
          response = await deps.model({
            system: PLANNER_SYSTEM,
            tools: TOOL_DEFINITIONS,
            messages: session.messages,
            timeoutMs: Math.min(options.modelTimeoutMs, remaining),
          });
        } catch (err) {
          const timedOut = isModelTimeout(err);
          // Log the failure kind only, never the conversation.
          console.warn(`planner model call failed (${timedOut ? "timeout" : (err as Error).name})`);
          steps.push({
            kind: "model",
            ok: false,
            detail: timedOut ? "timeout" : "error",
            latencyMs: Math.round(performance.now() - callStarted),
          });
          session.messages.length = checkpoint;
          return fallback(session, req.message, timedOut ? "timeout" : "error", steps, traceId);
        }

        steps.push({
          kind: "model",
          ok: true,
          detail: response.stop_reason ?? "done",
          latencyMs: Math.round(performance.now() - callStarted),
          tokensIn: response.usage.input_tokens,
          tokensOut: response.usage.output_tokens,
          cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
          cacheWriteTokens: response.usage.cache_creation_input_tokens ?? 0,
          model: response.model,
        });

        if (response.stop_reason === "refusal") {
          session.messages.length = checkpoint;
          return fallback(session, req.message, "refusal", steps, traceId);
        }

        // Append the whole content (thinking blocks included) unchanged.
        session.messages.push({ role: "assistant", content: response.content });
        const text = response.content
          .flatMap((b) => (b.type === "text" ? [b.text.trim()] : []))
          .filter(Boolean)
          .join("\n\n");
        const toolUses = response.content.filter(
          (b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use",
        );

        // Offer to share the location only while none is shared, and only when a plan
        // needed it or the model asked for the start (never on the model's say alone
        // once a location exists).
        const askLocation = (asked = false) =>
          !session.registry.has("here") &&
          (asked || steps.some((s) => s.errorCode === "needs_location"));

        if (toolUses.length === 0) {
          session.notes = [];
          const plan = planView(session);
          record({
            traceId,
            sessionId: session.id,
            outcome: "ok",
            steps,
            promptVersion: PLANNER_PROMPT_VERSION,
          });
          return {
            sessionId: session.id,
            reply: text || "Tell me where you'd like to go.",
            source: "ai",
            steps: steps.map(publicStep),
            ...(plan && { plan }),
            ...(askLocation() && { askLocation: true }),
          };
        }

        // A plan sent alongside its first searches is checked first, so they can use it.
        // The other calls are independent and run in parallel; all results go back
        // in one message, in the order the model made the calls.
        const done = new Map<string, Awaited<ReturnType<typeof callTool>>>();
        for (const b of toolUses.filter((b) => b.name === "draft_plan")) {
          done.set(b.id, await callTool(b, ctx));
        }
        await Promise.all(
          toolUses
            .filter((b) => b.name !== "draft_plan")
            .map(async (b) => done.set(b.id, await callTool(b, ctx))),
        );
        const outcomes = toolUses.map((b) => done.get(b.id)!);
        for (const o of outcomes) steps.push({ ...o.step, errorCode: o.errorCode });
        session.messages.push({ role: "user", content: outcomes.map((o) => o.result) });

        const clarification = outcomes.find((o) => o.success?.clarification)?.success
          ?.clarification;
        const proposal = outcomes.find((o) => o.success?.proposal)?.success?.proposal;
        const infeasible = outcomes.find((o) => o.success?.infeasible)?.success?.infeasible;
        if (clarification || proposal || infeasible) {
          session.notes = [];
          const plan = planView(session, proposal);
          const outcome = clarification ? "clarification" : proposal ? "proposal" : "infeasible";
          record({
            traceId,
            sessionId: session.id,
            outcome,
            steps,
            promptVersion: PLANNER_PROMPT_VERSION,
          });
          const fallbackReply = {
            clarification: clarification?.question ?? "",
            proposal: "Here's the trip. Confirm it to save it.",
            infeasible: "I can't fit everything you asked for. Pick what to change:",
          }[outcome];
          return {
            sessionId: session.id,
            // save_trip ends the turn, so its note is usually the model's only reply.
            reply: text || outcomes.find((o) => o.success?.note)?.success?.note || fallbackReply,
            source: "ai",
            steps: steps.map(publicStep),
            ...(plan && { plan }),
            ...(clarification &&
              askLocation(outcomes.some((o) => o.success?.askLocation)) && { askLocation: true }),
            ...(clarification
              ? { clarification }
              : proposal
                ? { proposal }
                : { infeasible: infeasible! }),
          };
        }
      }

      // Out of steps: the last tool results are in, so the history is still valid,
      // but this turn produced no answer. Undo it rather than leave it half done.
      session.messages.length = checkpoint;
      return fallback(session, req.message, "step_limit", steps, traceId);
    } finally {
      session.busy = false;
    }
  }

  function findProposal(proposalId: string, sessionId: string) {
    const session = deps.sessions.get(sessionId);
    const proposal = session?.proposals.get(proposalId);
    if (!session || !proposal)
      throw new PlannerError("not_found", "That plan is no longer available.");
    if (proposal.status === "pending" && Date.parse(proposal.expiresAt) < now().getTime()) {
      proposal.status = "expired";
    }
    return { session, proposal };
  }

  const savedTrips = new Map<string, string>();

  async function confirm(proposalId: string, sessionId: string): Promise<ConfirmResponse> {
    const { session, proposal } = findProposal(proposalId, sessionId);
    // Confirming twice (a double click, a retried request) returns the same trip.
    const already = savedTrips.get(proposal.id);
    if (proposal.status === "confirmed" && already) return { tripId: already, proposal };
    if (proposal.status === "expired") {
      throw new PlannerError("expired", "This plan has expired or was replaced. Ask for it again.");
    }
    if (proposal.status !== "pending") {
      throw new PlannerError("already_resolved", "This plan was already rejected.");
    }
    if (!deps.saveTrip)
      throw new PlannerError("save_failed", "Saving trips isn't available right now.");

    let tripId: string;
    try {
      tripId = await deps.saveTrip(proposal);
    } catch (err) {
      console.warn(`trip save failed (${(err as Error).name})`);
      throw new PlannerError("save_failed", "Couldn't save the trip. Try again in a moment.");
    }
    proposal.status = "confirmed";
    savedTrips.set(proposal.id, tripId);
    // That trip is done: the next one starts from a new plan.
    session.plan = undefined;
    session.notes.push(
      `The traveller confirmed and saved the trip "${proposal.title}". Its plan is closed; draft a new plan for the next trip.`,
    );
    return { tripId, proposal };
  }

  async function reject(proposalId: string, sessionId: string): Promise<TripProposal> {
    const { session, proposal } = findProposal(proposalId, sessionId);
    if (proposal.status === "rejected") return proposal;
    if (proposal.status !== "pending") {
      throw new PlannerError("already_resolved", "This plan can't be rejected any more.");
    }
    proposal.status = "rejected";
    session.notes.push(`The traveller rejected the proposed trip "${proposal.title}".`);
    return proposal;
  }

  return { turn, confirm, reject };
}

/**
 * The current plan for the browser: each slot, whether a search has found it,
 * and, once a trip is proposed, the place that fills it.
 */
function planView(session: PlannerSession, proposal?: TripProposal): PlanView | undefined {
  const plan = session.plan;
  if (!plan) return undefined;
  return {
    version: plan.version,
    summary: plan.draft.summary,
    mode: plan.draft.mode,
    order: plan.draft.order,
    constraints: plan.draft.constraints,
    objective: plan.draft.objective,
    slots: plan.draft.slots.map((s, i) => {
      // With a solver answer, slots map to stops by its assignment (it may reorder or skip).
      const sol = session.solution?.planVersion === plan.version ? session.solution : undefined;
      if (proposal && sol) {
        if (sol.skipped.includes(s.slot)) return { ...s, status: "skipped" as const };
        const ref = sol.assignment.get(s.slot);
        const chosen = proposal.stops.find((p) => p.ref === ref);
        if (chosen) return { ...s, status: "chosen" as const, place: chosen.name };
      }
      const chosen = sol ? undefined : proposal?.stops[i];
      if (chosen) return { ...s, status: "chosen" as const, place: chosen.name };
      const found = s.source === "here" || (plan.candidates.get(s.slot)?.size ?? 0) > 0;
      return { ...s, status: found ? ("found" as const) : ("pending" as const) };
    }),
  };
}

/** Steps as the browser sees them: no token counts or internal error codes. */
function publicStep({
  kind,
  name,
  ok,
  detail,
  latencyMs,
  attempts,
}: PlannerTrace["steps"][number]): PlanStep {
  return { kind, name, ok, detail, latencyMs, attempts };
}
