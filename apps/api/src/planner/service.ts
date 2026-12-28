import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type Anthropic from "@anthropic-ai/sdk";
import type {
  ConfirmResponse,
  FallbackReason,
  NoteCitation,
  PlaceNote,
  PlanRequest,
  PlanResponse,
  PlanStep,
  PlanStreamEvent,
  PlanView,
  PreferenceKey,
  PreferenceSetting,
  TripProposal,
} from "@hariat/shared";
import { billable, type TokenBudget } from "../ai/budget";
import type { Geocoder } from "../chat/geocode";
import { basicParse } from "../chat/parse";
import type { Matrix } from "../routing/matrix";
import type { Router } from "../routing/types";
import { isStale, openTrip, type RunningTrip } from "./change";
import { addData, addText, checkGrounding, emptyEvidence, type Evidence } from "./grounding";
import { isModelTimeout, type PlannerModel } from "./model";
import { BAD_TOOL_CALL_NOTE, OllamaError } from "./ollama";
import { citationsOf, readCitations, withoutMarkers, type SeenNote } from "./notes";
import { preferencesContext, preferenceUses } from "./preferences";
import { PLANNER_PROMPT_VERSION, PLANNER_SYSTEM } from "./prompt";
import { shareLocation, type PlannerSession, type SessionStore } from "./session";
import {
  RETRYABLE,
  runTool,
  TOOL_DEFINITIONS,
  ToolError,
  type ToolContext,
  type ToolSuccess,
} from "./tools";

export type PlannerErrorKind =
  | "not_found"
  | "busy"
  | "expired"
  | "already_resolved"
  | "save_failed"
  /** An Idempotency-Key already used for a different request. */
  | "idempotency_conflict"
  /** The trip being changed has finished, moved on, or been changed by something else. */
  | "trip_changed"
  /** The traveller went away (closed the stream) before the turn finished. */
  | "cancelled";

export class PlannerError extends Error {
  constructor(
    readonly kind: PlannerErrorKind,
    message: string = kind,
  ) {
    super(message);
    this.name = "PlannerError";
  }
}

/** An Idempotency-Key and a hash of the request it was sent with. */
export interface IdempotencyClaim {
  key: string;
  requestHash: string;
}

/** A confirmation already recorded under an Idempotency-Key. */
export interface RecordedConfirmation {
  requestHash: string;
  response: ConfirmResponse;
}

/**
 * Thrown by a TripSaver when the key was claimed first (by a concurrent or earlier request):
 * nothing was saved, and the planner replays what was recorded.
 */
export class IdempotencyReplay extends Error {
  constructor(readonly recorded: RecordedConfirmation) {
    super("idempotency key already used");
    this.name = "IdempotencyReplay";
  }
}

/** Thrown by a TripSaver when the trip a proposal changes isn't as it was. Nothing was saved. */
export class TripMovedOn extends Error {
  constructor() {
    super("the trip changed since this was proposed");
    this.name = "TripMovedOn";
  }
}

/**
 * Writes a confirmed trip, or the next revision of the one it changes. Postgres in the app; a fake in tests. With a claim, it records the
 * key and the response in the same transaction as the trip, so a key is never half-used.
 */
export type TripSaver = (
  userId: string,
  proposal: TripProposal,
  claim?: IdempotencyClaim,
) => Promise<string>;

/** Looks up a recorded confirmation, so a retry is answered even after a restart. */
export type ConfirmationLookup = (
  userId: string,
  key: string,
) => Promise<RecordedConfirmation | undefined>;

/** One redacted row per step: names, outcomes, timings and token counts. No text, no places. */
export interface PlannerTrace {
  traceId: string;
  sessionId: string;
  outcome: "ok" | "clarification" | "proposal" | "infeasible" | "fallback";
  fallbackReason?: string;
  /** The numeric grounding check on the reply: counts only, never the text. */
  replyCheck?: ReplyCheck;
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

export interface ReplyCheck {
  /** Numbers with a unit found in the reply. */
  numbers: number;
  /** Of those, how many matched nothing the traveller or the tools supplied. */
  ungrounded: number;
  /** The reply was swapped for a safe one: because of them, or for citing a note there isn't. */
  replaced: boolean;
}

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
  /** With less of the turn left than this, it falls back instead of paying for a model call. */
  minModelCallMs: number;
  /** How long a computed route may be reused in a conversation (traffic changes). */
  routeMaxAgeMs: number;
  /** The traveller has moved once their position is this far from the last one. */
  minMoveM: number;
}

export interface PlannerDeps {
  /** Absent when no AI is configured: every turn falls back. */
  model?: PlannerModel;
  /** Who plans, as the app names it: "Claude", "Ollama (qwen3:8b)". */
  plannedBy?: string;
  /** The traveller's saved preferences, read at the start of each turn. A guest has no id. */
  loadPreferences?: (userId: string | undefined) => Promise<PreferenceSetting[]>;
  /** Notes that a proposed trip used these saved preferences. */
  preferencesUsed?: (userId: string, keys: PreferenceKey[]) => Promise<void>;
  /** The notes a user wrote about any of these places. A guest has no id, and no notes. */
  notesAbout?: (userId: string | undefined, placeIds: string[]) => Promise<PlaceNote[]>;
  sessions: SessionStore;
  /** The planner's place search (Google Places when configured, which knows opening hours). */
  geocode: Geocoder;
  route?: Router;
  /** For optimize_trip; without it the planner can still plan fixed trips. */
  matrix?: Matrix;
  saveTrip?: TripSaver;
  /** A trip of this user's that is under way, to change it. Null if there is none. */
  loadRunningTrip?: (userId: string, tripId: string) => Promise<RunningTrip | null>;
  findConfirmation?: ConfirmationLookup;
  trace?: PlannerTraceSink;
  /** Model tokens per person per day. Absent: no limit. */
  budget?: TokenBudget;
  /**
   * Prompt the model once a turn when it stops partway through a plan. For small local
   * models, which announce the next tool call and then end the turn without making it.
   */
  nudgeUnfinished?: boolean;
  options: PlannerOptions;
  now?: () => Date;
}

/** For a streamed turn: progress as it happens, and a way to stop it. */
export interface TurnOptions {
  /** Who is asking, from their session cookie. Undefined for a guest. */
  userId?: string;
  /** Whether that user is a temporary guest account. */
  guest?: boolean;
  /** The caller's address: how a guest's daily token budget is counted. */
  ip?: string;
  /** Called as each model or tool call starts and finishes. Must not throw. */
  onEvent?: (event: Extract<PlanStreamEvent, { type: "start" | "step" }>) => void;
  /** Aborts the turn: the model call in flight is cancelled and nothing is kept. */
  signal?: AbortSignal;
}

export interface Planner {
  turn(req: PlanRequest, opts?: TurnOptions): Promise<PlanResponse>;
  /**
   * Saves a proposal as this user's trip. With an Idempotency-Key, a repeat returns the
   * recorded response instead of saving again. routeChoice: 0 or left out for the recommended
   * route, 1 or 2 for an alternative.
   */
  confirm(
    proposalId: string,
    sessionId: string,
    userId: string,
    idempotencyKey?: string,
    routeChoice?: number,
  ): Promise<ConfirmResponse>;
  reject(proposalId: string, sessionId: string, userId?: string): Promise<TripProposal>;
}

/** "14:30" on the traveller's clock. */
function localClock(at: Date, utcOffsetMinutes: number): string {
  const d = new Date(at.getTime() + utcOffsetMinutes * 60_000);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Stop reasons that mean the model ran out of room before it finished. */
const TRUNCATED: ReadonlySet<Anthropic.Beta.BetaMessage["stop_reason"]> = new Set([
  "max_tokens",
  "model_context_window_exceeded",
]);

/** Sent once when the model ends its turn partway through a plan (`nudgeUnfinished`). */
const UNFINISHED_NOTE =
  "[You stopped before proposing the trip. If you can go on, make the next tool call now instead " +
  "of describing it. If you can't, tell the traveller why, or ask what you need to know.]";

/** The conversation with a note added to its last message; the original is left as it was. */
function withNote(
  messages: Anthropic.Beta.BetaMessageParam[],
  note: string,
): Anthropic.Beta.BetaMessageParam[] {
  // The loop only calls the model after a user message (the traveller's, or tool results).
  const { content } = messages.at(-1) as Anthropic.Beta.BetaUserMessageParam;
  const noted =
    typeof content === "string"
      ? `${content}\n\n${note}`
      : [...content, { type: "text" as const, text: note }];
  return [...messages.slice(0, -1), { role: "user", content: noted }];
}

/** Waits for `work`, but no longer than `ms` or until `signal` aborts. */
async function within<T>(
  work: Promise<T>,
  ms: number,
  signal?: AbortSignal,
): Promise<{ done: true; value: T } | { done: false; why: "deadline" | "cancelled" }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      work.then((value) => ({ done: true as const, value })),
      new Promise<{ done: false; why: "deadline" }>((r) => {
        timer = setTimeout(() => r({ done: false, why: "deadline" }), Math.max(0, ms));
      }),
      new Promise<{ done: false; why: "cancelled" }>((r) => {
        onAbort = () => r({ done: false, why: "cancelled" });
        if (signal?.aborted) onAbort();
        else signal?.addEventListener("abort", onAbort, { once: true });
      }),
    ]);
  } finally {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }
}

/** Replies used when the model's own reply states numbers nothing backs up. */
const UNGROUNDED_REPLY = {
  ok: "I couldn't check the times or distances in my answer, so I've left them out. Ask me to plan the trip and I'll look them up.",
  clarification: "Which of these did you mean?",
  clarificationOpen: "Can you tell me a bit more about where you'd like to go?",
  proposal:
    "Here's the trip. The times and distances on it come from the route. Confirm it to save it.",
  infeasible: "I can't fit everything you asked for. Pick what to change:",
};

/**
 * What the reply's numbers may come from: the traveller's messages (with the
 * app's context note), every tool result, and the proposals the app built.
 * Not the model's own earlier replies or tool arguments.
 */
function evidenceFor(
  session: PlannerSession,
  utcOffsetMinutes: number,
  cited: SeenNote[] = [],
): Evidence {
  const ev = emptyEvidence();
  // Shown under the reply with their dates, so the traveller sees where a number is from.
  for (const n of cited) addText(ev, n.text);
  // Named in the note about a trip under way, which is otherwise read as the traveller's text.
  for (const { name, address } of session.changedPlaces) addData(ev, { name, address }, 0);
  for (const m of session.messages) {
    if (m.role !== "user") continue;
    if (typeof m.content === "string") {
      addText(ev, m.content, true);
      continue;
    }
    for (const block of m.content) {
      if (block.type === "text") addText(ev, block.text, true);
      if (block.type !== "tool_result" || typeof block.content !== "string") continue;
      try {
        addData(ev, JSON.parse(block.content), utcOffsetMinutes);
      } catch {
        addText(ev, block.content);
      }
    }
  }
  for (const p of session.proposals.values()) addData(ev, p, utcOffsetMinutes);
  return ev;
}

const FALLBACK_REPLY: Record<FallbackReason | "deadline" | "step_limit", string> = {
  not_configured:
    "The AI planner isn't set up on this server. I've put what you asked for into the Directions form instead.",
  timeout:
    "The planner took too long to answer. I've put what you asked for into the Directions form.",
  error: "The planner ran into a problem. I've put what you asked for into the Directions form.",
  refusal: "I can't help plan that one. You can still build a route in the Directions form.",
  budget:
    "You've used today's share of the AI planner. It's back tomorrow (midnight UTC). I've put what you asked for into the Directions form.",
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
      // So the step list can name the model that failed.
      ...(deps.model && deps.plannedBy && { plannedBy: deps.plannedBy }),
      steps: steps.map(publicStep),
      prefill: queries,
    };
  }

  /**
   * Runs the numeric grounding check and the citation check, and swaps the reply for a safe
   * one if either fails.
   */
  function grounded(
    session: PlannerSession,
    reply: string,
    safeReply: string,
    utcOffsetMinutes: number,
    proposal?: TripProposal,
  ): { reply: string; replyCheck: ReplyCheck; citations?: NoteCitation[] } {
    const { reply: numbered, cited, unknown } = readCitations(session, reply);
    const { quantities, ungrounded } = checkGrounding(
      numbered,
      evidenceFor(session, utcOffsetMinutes, cited),
    );
    const replaced = ungrounded.length > 0 || unknown;
    if (replaced) {
      console.warn(
        `planner reply replaced: ${ungrounded.length} ungrounded number(s)${unknown ? ", a note that isn't there" : ""}`,
      );
    }
    const citations = citationsOf(session, replaced ? [] : cited, proposal?.stops);
    return {
      reply: replaced ? safeReply : numbered,
      ...(citations.length > 0 && { citations }),
      replyCheck: { numbers: quantities.length, ungrounded: ungrounded.length, replaced },
    };
  }

  /** The conversation, unless it belongs to someone else: then it doesn't exist for them. */
  function ownSession(id: string | undefined, userId: string | undefined) {
    const session = id ? deps.sessions.get(id) : undefined;
    return session && (!session.userId || session.userId === userId) ? session : undefined;
  }

  /**
   * Puts the trip the traveller is on into the conversation, or again if it has moved on. A
   * message about something else closes it, so the next plan is a new trip.
   */
  async function followTrip(session: PlannerSession, req: PlanRequest, userId?: string) {
    if (!req.change) {
      if (!session.change) return;
      session.change = undefined;
      session.plan = undefined;
      session.solution = undefined;
      session.notes.push("The traveller is no longer changing that trip. Draft a new plan.");
      return;
    }
    const { tripId, next } = req.change;
    if (!userId || !deps.loadRunningTrip) {
      throw new PlannerError("not_found", "Sign in to change a saved trip.");
    }
    let trip: RunningTrip | null;
    try {
      trip = await deps.loadRunningTrip(userId, tripId);
    } catch (err) {
      console.warn(`running trip unavailable (${(err as Error).name})`);
      throw new PlannerError("save_failed", "Couldn't open that trip. Try again in a moment.");
    }
    if (!trip || next >= trip.stops.length) {
      throw new PlannerError("trip_changed", "That trip isn't under way any more.");
    }
    if (!isStale(session, trip, next)) return;
    // Offers for how the trip was before can't be taken any more.
    for (const p of session.proposals.values()) if (p.status === "pending") p.status = "expired";
    session.notes.push(openTrip(session, trip, next, now().getTime(), req.utcOffsetMinutes ?? 0));
  }

  async function turn(req: PlanRequest, opts: TurnOptions = {}): Promise<PlanResponse> {
    const session = deps.sessions.getOrCreate(ownSession(req.sessionId, opts.userId)?.id);
    // A guest who signs in keeps the conversation, and from then on it's theirs alone.
    if (opts.userId) session.userId = opts.userId;
    const traceId = randomUUID();
    const steps: PlannerTrace["steps"] = [];
    const { signal } = opts;
    const emit: NonNullable<TurnOptions["onEvent"]> = (event) => {
      try {
        opts.onEvent?.(event);
      } catch {
        // A broken listener (a closed stream) must not break the turn.
      }
    };
    /** Records the step and tells the listener it finished. */
    const pushStep = (s: PlannerTrace["steps"][number]) => {
      steps.push(s);
      emit({ type: "step", step: publicStep(s) });
    };

    if (!deps.model) return fallback(session, req.message, "not_configured", steps, traceId);
    if (session.busy) throw new PlannerError("busy", "Still working on your last message.");
    session.busy = true;
    if (deps.budget) {
      // If the count can't be read, planning goes on: the per-minute limits still hold.
      const allowed = await deps.budget.allows(opts).catch((err: unknown) => {
        console.warn(`token budget unavailable (${(err as Error).name})`);
        return true;
      });
      if (!allowed) {
        session.busy = false;
        return fallback(session, req.message, "budget", steps, traceId);
      }
    }

    const started = performance.now();
    const elapsed = () => performance.now() - started;
    // Everything this turn adds to the conversation; removed again if the turn fails,
    // so a failed turn never leaves half a tool exchange behind.
    const checkpoint = session.messages.length;
    /** Set when tools are still running after the turn gave up: they release the session. */
    let lateTools: Promise<unknown> | undefined;

    /** The traveller left: undo the turn, keep the trace, and say so to the caller. */
    const cancelled = () => {
      session.messages.length = checkpoint;
      record({
        traceId,
        sessionId: session.id,
        outcome: "fallback",
        fallbackReason: "cancelled",
        steps,
        promptVersion: PLANNER_PROMPT_VERSION,
      });
      return new PlannerError("cancelled", "The request was cancelled.");
    };

    try {
      if (req.here) shareLocation(session, req.here, options.minMoveM);
      await followTrip(session, req, opts.userId);
      // Read each turn, so a preference changed in the settings applies to the next message.
      // Without them the turn goes on: they're a convenience, not a requirement.
      const prefs = await (deps.loadPreferences?.(opts.userId) ?? Promise.resolve([])).catch(
        (err: unknown) => {
          console.warn(`saved preferences unavailable (${(err as Error).name})`);
          return [] as PreferenceSetting[];
        },
      );
      const prefUses = (plan: PlanView | undefined) => {
        const uses = plan ? preferenceUses(prefs, plan) : [];
        return uses.length ? { preferences: uses } : {};
      };
      /** Offered this turn, one per key: the last one the model settled on. */
      const offered = new Map<PreferenceKey, PreferenceSetting>();
      const offers = () => (offered.size ? { offeredPreferences: [...offered.values()] } : {});
      const context = [
        ...session.notes,
        preferencesContext(prefs),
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
        preferences: prefs,
        ...(deps.notesAbout && { notesAbout: (ids) => deps.notesAbout!(opts.userId, ids) }),
        maxWaitMinutes: options.maxWaitMinutes,
        maxCandidates: options.maxCandidates,
        proposalTtlMs: options.proposalTtlMs,
        routeMaxAgeMs: options.routeMaxAgeMs,
        now,
      };

      const offset = ctx.utcOffsetMinutes;
      /** The last model call came back as an unreadable tool call: this one is its retry. */
      let retrying = false;
      let nudged = false;
      for (let step = 0; step < options.maxSteps; step++) {
        if (signal?.aborted) throw cancelled();
        const remaining = options.turnDeadlineMs - elapsed();
        if (remaining < options.minModelCallMs) {
          session.messages.length = checkpoint;
          return fallback(session, req.message, "deadline", steps, traceId);
        }

        const callStarted = performance.now();
        let response: Anthropic.Beta.BetaMessage;
        emit({ type: "start", kind: "model" });
        try {
          response = await deps.model({
            system: PLANNER_SYSTEM,
            tools: TOOL_DEFINITIONS,
            // The note goes with this call only; it isn't kept in the conversation.
            messages: retrying ? withNote(session.messages, BAD_TOOL_CALL_NOTE) : session.messages,
            // Whole milliseconds: the SDK rejects a fractional timeout.
            timeoutMs: Math.floor(Math.min(options.modelTimeoutMs, remaining)),
            ...(signal && { signal }),
          });
        } catch (err) {
          if (signal?.aborted) throw cancelled();
          const timedOut = isModelTimeout(err);
          const unreadable = err instanceof OllamaError && err.code === "bad_tool_call";
          // Log the failure kind only, never the conversation.
          console.warn(`planner model call failed (${timedOut ? "timeout" : (err as Error).name})`);
          pushStep({
            kind: "model",
            ok: false,
            detail: timedOut ? "timeout" : unreadable ? "bad_tool_call" : "error",
            latencyMs: Math.round(performance.now() - callStarted),
          });
          if (unreadable && !retrying) {
            retrying = true;
            continue;
          }
          session.messages.length = checkpoint;
          return fallback(session, req.message, timedOut ? "timeout" : "error", steps, traceId);
        }

        retrying = false;
        pushStep({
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
        // Cut off mid-answer: the text or a tool call may be incomplete, so none of it is used.
        if (TRUNCATED.has(response.stop_reason)) {
          console.warn(`planner model reply cut off (${response.stop_reason})`);
          session.messages.length = checkpoint;
          return fallback(session, req.message, "error", steps, traceId);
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

        // Worked on a plan this turn, then stopped with neither a proposal nor a question.
        const unfinished =
          toolUses.length === 0 &&
          !!session.plan &&
          steps.some((s) => s.kind === "tool" && s.ok && s.name !== "offer_preference") &&
          !steps.some((s) => s.errorCode === "unavailable") &&
          !text.endsWith("?");
        if (
          deps.nudgeUnfinished &&
          unfinished &&
          !nudged &&
          step + 1 < options.maxSteps &&
          options.turnDeadlineMs - elapsed() >= options.minModelCallMs
        ) {
          nudged = true;
          session.messages.push({ role: "user", content: UNFINISHED_NOTE });
          continue;
        }

        if (toolUses.length === 0) {
          session.notes = [];
          const plan = planView(session);
          const { reply, replyCheck, citations } = grounded(
            session,
            text || "Tell me where you'd like to go.",
            UNGROUNDED_REPLY.ok,
            offset,
          );
          record({
            traceId,
            sessionId: session.id,
            outcome: "ok",
            replyCheck,
            steps,
            promptVersion: PLANNER_PROMPT_VERSION,
          });
          return {
            sessionId: session.id,
            reply,
            source: "ai",
            ...(deps.plannedBy && { plannedBy: deps.plannedBy }),
            steps: steps.map(publicStep),
            ...(plan && { plan }),
            ...prefUses(plan),
            ...offers(),
            ...(citations && { citations }),
            ...(askLocation() && { askLocation: true }),
          };
        }

        // A plan sent alongside its first searches is checked first, so they can use it.
        // The other calls are independent and run in parallel (except as below); all
        // results go back in one message, in the order the model made the calls.
        const done = new Map<string, Awaited<ReturnType<typeof callTool>>>();
        const run = async (b: Anthropic.Beta.BetaToolUseBlock) => {
          emit({ type: "start", kind: "tool", name: b.name });
          const o = await callTool(b, ctx);
          done.set(b.id, o);
          emit({ type: "step", step: publicStep(o.step) });
        };
        // A search on the way needs the destination found first, so in a batch with one,
        // the geocode_place calls run before the rest.
        const onTheWay = toolUses.some(
          (b) =>
            b.name === "search_nearby_places" &&
            (b.input as { on_the_way?: unknown } | null)?.on_the_way === true,
        );
        const first = (b: Anthropic.Beta.BetaToolUseBlock) =>
          b.name === "draft_plan" ? 0 : onTheWay && b.name === "geocode_place" ? 1 : 2;
        const tools = (async () => {
          for (const b of toolUses.filter((b) => first(b) === 0)) await run(b);
          await Promise.all(toolUses.filter((b) => first(b) === 1).map(run));
          await Promise.all(toolUses.filter((b) => first(b) === 2).map(run));
        })();
        // The turn's deadline covers tool calls too: a slow provider can't hold it past it.
        const waited = await within(tools, options.turnDeadlineMs - elapsed(), signal);
        if (!waited.done) {
          // The calls still running finish in the background. They keep the session busy
          // until then, and a proposal one of them makes is never shown, so it's expired.
          lateTools = tools.finally(() => {
            for (const o of done.values()) {
              if (o.success?.proposal) o.success.proposal.status = "expired";
            }
            session.busy = false;
          });
          for (const b of toolUses) {
            const o = done.get(b.id);
            steps.push(
              o
                ? { ...o.step, errorCode: o.errorCode }
                : { kind: "tool", name: b.name, ok: false, detail: waited.why, latencyMs: 0 },
            );
          }
          if (waited.why === "cancelled") throw cancelled();
          session.messages.length = checkpoint;
          return fallback(session, req.message, "deadline", steps, traceId);
        }
        const outcomes = toolUses.map((b) => done.get(b.id)!);
        for (const o of outcomes) steps.push({ ...o.step, errorCode: o.errorCode });
        session.messages.push({ role: "user", content: outcomes.map((o) => o.result) });

        for (const { success } of outcomes) {
          const p = success?.offeredPreference;
          if (p) offered.set(p.key, p);
        }

        const clarification = outcomes.find((o) => o.success?.clarification)?.success
          ?.clarification;
        const proposal = outcomes.find((o) => o.success?.proposal)?.success?.proposal;
        const infeasible = outcomes.find((o) => o.success?.infeasible)?.success?.infeasible;
        if (clarification || proposal || infeasible) {
          session.notes = [];
          const plan = planView(session, proposal);
          const outcome = clarification ? "clarification" : proposal ? "proposal" : "infeasible";
          const fallbackReply = {
            clarification: clarification?.question ?? "",
            proposal: "Here's the trip. Confirm it to save it.",
            infeasible: "I can't fit everything you asked for. Pick what to change:",
          }[outcome];
          const safeReply =
            outcome === "clarification"
              ? clarification!.options.length > 0
                ? UNGROUNDED_REPLY.clarification
                : UNGROUNDED_REPLY.clarificationOpen
              : UNGROUNDED_REPLY[outcome];
          const { reply, replyCheck, citations } = grounded(
            session,
            // save_trip ends the turn, so its note is usually the model's only reply.
            text || outcomes.find((o) => o.success?.note)?.success?.note || fallbackReply,
            safeReply,
            offset,
            proposal,
          );
          if (clarification) clarification.question = withoutMarkers(clarification.question);
          // The question is the model's text too; it goes out with the same check.
          if (
            clarification &&
            checkGrounding(clarification.question, evidenceFor(session, offset)).ungrounded.length
          ) {
            clarification.question = safeReply;
          }
          record({
            traceId,
            sessionId: session.id,
            outcome,
            replyCheck,
            steps,
            promptVersion: PLANNER_PROMPT_VERSION,
          });
          const uses = prefUses(plan);
          const used = uses.preferences?.filter((u) => u.used).map((u) => u.key) ?? [];
          if (proposal && opts.userId && used.length) {
            deps.preferencesUsed?.(opts.userId, used).catch((err: unknown) => {
              console.warn(`preference use not recorded (${(err as Error).name})`);
            });
          }
          return {
            sessionId: session.id,
            reply,
            source: "ai",
            ...(deps.plannedBy && { plannedBy: deps.plannedBy }),
            steps: steps.map(publicStep),
            ...(plan && { plan }),
            ...uses,
            ...offers(),
            ...(citations && { citations }),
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
      if (!lateTools) session.busy = false;
      // Every way out of the turn: answered, fallen back or cancelled, the tokens were spent.
      deps.budget
        ?.spend(
          opts,
          steps.reduce((n, s) => n + billable(s), 0),
        )
        .catch((err: unknown) => {
          console.warn(`token budget not updated (${(err as Error).name})`);
        });
    }
  }

  function findProposal(proposalId: string, sessionId: string, userId: string | undefined) {
    const session = ownSession(sessionId, userId);
    const proposal = session?.proposals.get(proposalId);
    if (!session || !proposal)
      throw new PlannerError("not_found", "That plan is no longer available.");
    if (proposal.status === "pending" && Date.parse(proposal.expiresAt) < now().getTime()) {
      proposal.status = "expired";
    }
    return { session, proposal };
  }

  /** Confirms being saved right now, so a duplicate in flight shares the same save. */
  const saving = new Map<string, Promise<ConfirmResponse>>();

  async function confirm(
    proposalId: string,
    sessionId: string,
    userId: string,
    idempotencyKey?: string,
    routeChoice = 0,
  ): Promise<ConfirmResponse> {
    // The choice is part of the request: the same key can't save a different route.
    const request = `confirm:${proposalId}:${sessionId}${routeChoice ? `:route${routeChoice}` : ""}`;
    const claim = idempotencyKey && {
      key: idempotencyKey,
      requestHash: createHash("sha256").update(request).digest("hex"),
    };
    // Checked before the session: a retry after a restart still gets the saved trip.
    if (claim && deps.findConfirmation) {
      const recorded = await deps.findConfirmation(userId, claim.key);
      if (recorded) return replay(recorded, claim, proposalId, sessionId, userId);
    }
    const saveKey = `${userId}:${proposalId}`;
    const inFlight = saving.get(saveKey);
    if (inFlight) return inFlight;
    const pending = save(proposalId, sessionId, userId, claim || undefined, routeChoice);
    saving.set(saveKey, pending);
    try {
      return await pending;
    } finally {
      saving.delete(saveKey);
    }
  }

  /** The recorded response, if the key was used for this same confirmation. */
  function replay(
    recorded: RecordedConfirmation,
    claim: IdempotencyClaim,
    proposalId: string,
    sessionId: string,
    userId: string,
  ): ConfirmResponse {
    if (recorded.requestHash !== claim.requestHash) {
      throw new PlannerError(
        "idempotency_conflict",
        "This Idempotency-Key was already used for a different request.",
      );
    }
    // The live proposal, when this process still has it: the recorded one has no path.
    const session = ownSession(sessionId, userId);
    const live = session?.proposals.get(proposalId);
    if (session && live) {
      live.status = "confirmed";
      session.savedTrips.set(live.id, recorded.response.tripId);
      return { tripId: recorded.response.tripId, proposal: live };
    }
    return recorded.response;
  }

  async function save(
    proposalId: string,
    sessionId: string,
    userId: string,
    claim: IdempotencyClaim | undefined,
    routeChoice: number,
  ): Promise<ConfirmResponse> {
    const { session, proposal: offered } = findProposal(proposalId, sessionId, userId);
    const proposal = offered.status === "pending" ? withRouteChosen(offered, routeChoice) : offered;
    // Confirming twice (a double click, a retried request) returns the same trip.
    const already = session.savedTrips.get(proposal.id);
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
      tripId = await deps.saveTrip(userId, proposal, claim);
    } catch (err) {
      if (err instanceof IdempotencyReplay && claim) {
        return replay(err.recorded, claim, proposalId, sessionId, userId);
      }
      if (err instanceof TripMovedOn) {
        offered.status = "expired";
        throw new PlannerError(
          "trip_changed",
          "Your trip has changed since this was planned. Ask again and I'll plan from where you are.",
        );
      }
      console.warn(`trip save failed (${(err as Error).name})`);
      throw new PlannerError("save_failed", "Couldn't save the trip. Try again in a moment.");
    }
    // A guest who signed in to save it: the conversation is theirs alone from here on.
    session.userId = userId;
    proposal.status = "confirmed";
    // The proposal is now the trip as saved, with the route that was chosen.
    session.proposals.set(proposal.id, proposal);
    session.savedTrips.set(proposal.id, tripId);
    // That trip is done: the next one starts from a new plan.
    session.plan = undefined;
    session.notes.push(
      proposal.change
        ? // The next message reads the trip again, at its new revision.
          "The traveller confirmed the change to their trip."
        : `The traveller confirmed and saved the trip "${proposal.title}". Its plan is closed; draft a new plan for the next trip.`,
    );
    return { tripId, proposal };
  }

  async function reject(
    proposalId: string,
    sessionId: string,
    userId?: string,
  ): Promise<TripProposal> {
    const { session, proposal } = findProposal(proposalId, sessionId, userId);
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
 * The proposal with the chosen route in place of the recommended one: its numbers, checks and
 * timeline, and the via points that keep a saved trip on it. The others are dropped.
 */
export function withRouteChosen(proposal: TripProposal, routeChoice: number): TripProposal {
  const { alternatives, ...rest } = proposal;
  if (routeChoice === 0) return rest;
  const alt = alternatives?.[routeChoice - 1];
  if (!alt) throw new PlannerError("not_found", "That route isn't one of this plan's.");
  const base: TripProposal = { ...rest };
  delete base.solution;
  delete base.eta;
  return {
    ...base,
    route: { ...alt.route, label: alt.label, why: alt.details, via: alt.via },
    avoidChecks: alt.avoidChecks,
    ...(alt.solution && { solution: alt.solution }),
    ...(alt.eta && { eta: alt.eta }),
  };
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
