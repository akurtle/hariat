/**
 * The replay model: a fixed list of answers, one per model call, that reads the tool
 * results it was sent (to pick refs) the way a well-behaved or a misbehaving model would.
 */
import type Anthropic from "@anthropic-ai/sdk";
import type { PlannerModel } from "../src/planner/model";

export type Msg = Anthropic.Beta.BetaMessageParam;
export type Block = Anthropic.Beta.BetaContentBlock;
/** One model call: blocks to answer with, or a whole message (e.g. a refusal). */
export type Step = (messages: Msg[]) => Block[] | Anthropic.Beta.BetaMessage;

let ids = 0;

export const toolUse = (name: string, input: unknown): Block =>
  ({ type: "tool_use", id: `toolu_eval_${++ids}`, name, input }) as Block;
export const text = (t: string): Block => ({ type: "text", text: t, citations: null }) as Block;

export function message(
  content: Block[],
  stop?: Anthropic.Beta.BetaMessage["stop_reason"],
): Anthropic.Beta.BetaMessage {
  return {
    id: `msg_eval_${++ids}`,
    type: "message",
    role: "assistant",
    model: "replay",
    content,
    stop_reason: stop ?? (content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn"),
    stop_sequence: null,
    usage: { input_tokens: 0, output_tokens: 0 },
  } as unknown as Anthropic.Beta.BetaMessage;
}

export function scripted(steps: Step[]): PlannerModel {
  let n = 0;
  return async ({ messages }) => {
    const step = steps[n++];
    if (!step) throw new Error(`replay script ran out after ${steps.length} model calls`);
    const out = step(messages);
    return Array.isArray(out) ? message(out) : out;
  };
}

/** Every tool result the model has been sent, parsed. */
export function results(messages: Msg[]): { isError: boolean; body: Record<string, unknown> }[] {
  return messages.flatMap((m) =>
    m.role === "user" && Array.isArray(m.content)
      ? m.content.flatMap((b) =>
          b.type === "tool_result"
            ? [{ isError: !!b.is_error, body: JSON.parse(String(b.content)) }]
            : [],
        )
      : [],
  );
}

/** The ref a tool gave a place, found by (the start of) its name. */
export function refOf(messages: Msg[], name: string): string {
  for (const { body } of results(messages).reverse()) {
    const found = [...((body.matches as []) ?? []), ...((body.places as []) ?? [])] as {
      ref: string;
      untrusted_text: { name: string };
    }[];
    const hit = found.find((p) => p.untrusted_text.name.startsWith(name));
    if (hit) return hit.ref;
  }
  throw new Error(`replay: no ref for "${name}"`);
}

/** The stop_refs optimize_trip returned last. */
export function solvedRefs(messages: Msg[]): string[] {
  const solved = results(messages)
    .reverse()
    .find((r) => r.body.status === "solved");
  if (!solved) throw new Error("replay: optimize_trip didn't solve");
  return solved.body.stop_refs as string[];
}

type Role = "origin" | "stop" | "destination";
type Source = "here" | "named" | "category";

export interface SlotOpts {
  kind?: string;
  required?: boolean;
  visit?: number;
}

/** A plan slot, as the model writes it in draft_plan. */
export const slot = (id: string, role: Role, source: Source, query?: string, o: SlotOpts = {}) => ({
  slot: id,
  role,
  source,
  query: query ?? null,
  kind: o.kind ?? null,
  required: o.required ?? true,
  visit_minutes: o.visit ?? null,
});

export interface PlanOpts {
  mode?: "drive" | "walk" | "bicycle";
  order?: "fixed" | "flexible";
  rules?: { before: string; after: string }[];
  arriveBy?: string;
  openOnArrival?: "must" | "prefer" | "ignore";
  objective?: "fastest" | "fewest_stops" | "lowest_fuel" | "accessible" | "balanced";
  avoid?: ("tolls" | "highways")[];
  wheelchairParking?: "must" | "prefer" | "ignore";
  fuel?: string;
  plug?: string;
  /** A must budget in CAD. */
  budget?: { amount: number; people?: number };
}

export const draftPlan = (slots: ReturnType<typeof slot>[], o: PlanOpts = {}) =>
  toolUse("draft_plan", {
    summary: "Eval trip",
    mode: o.mode ?? "drive",
    slots,
    order: o.order ?? "fixed",
    order_rules: o.rules ?? [],
    constraints: {
      arrive_by: o.arriveBy ? { time: o.arriveBy, strength: "must" } : null,
      max_detour_minutes: null,
      open_on_arrival: o.openOnArrival ?? "ignore",
      avoid: o.avoid ?? [],
      wheelchair_parking: o.wheelchairParking ?? "ignore",
      fuel_type: o.fuel ? { type: o.fuel, strength: "must" } : null,
      ev_connector: o.plug ? { type: o.plug, strength: "must" } : null,
      budget: o.budget
        ? {
            amount: o.budget.amount,
            currency: "CAD",
            people: o.budget.people ?? 1,
            strength: "must",
          }
        : null,
    },
    objective: o.objective ?? "fastest",
  });

export const geocode = (s: string, query: string) => toolUse("geocode_place", { slot: s, query });
export const search = (s: string, query: string, onTheWay = false) =>
  toolUse("search_nearby_places", { slot: s, query, ...(onTheWay && { on_the_way: true }) });
export const optimize = () => toolUse("optimize_trip", { choices: [] });
export const saveTrip = (stop_refs: string[], mode = "drive", note: string | null = null) =>
  toolUse("save_trip", { title: "Eval trip", stop_refs, mode, note });
export const route = (stop_refs: string[], mode = "drive") =>
  toolUse("compute_route", { stop_refs, mode });
export const estimate = (stop_ref: string, kind: string) =>
  toolUse("estimate_stop_duration", { stop_ref, kind });

export const offerPreference = (preference: string) => toolUse("offer_preference", { preference });
