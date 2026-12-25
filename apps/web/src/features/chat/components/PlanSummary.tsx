import type { EvConnector, FuelType, PlanView } from "@hariat/shared";

const ROLE: Record<PlanView["slots"][number]["role"], string> = {
  origin: "From",
  stop: "Stop",
  destination: "To",
};

const MODE: Record<PlanView["mode"], string> = { drive: "Drive", walk: "Walk", bicycle: "Cycle" };

const kindLabel = (kind: string) =>
  kind === "pickup_dropoff"
    ? "pick-up or drop-off"
    : kind === "ev_charging"
      ? "EV charging"
      : kind.replace(/_/g, " ");

const FUEL: Record<FuelType, string> = {
  regular: "regular gas",
  midgrade: "mid-grade gas",
  premium: "premium gas",
  diesel: "diesel",
  e85: "E85",
  lpg: "propane (LPG)",
};
const PLUG: Record<EvConnector, string> = {
  ccs1: "CCS1",
  ccs2: "CCS2",
  chademo: "CHAdeMO",
  j1772: "J1772",
  type_2: "Type 2",
  nacs: "NACS (Tesla)",
};

const OBJECTIVE: Record<Exclude<PlanView["objective"], "fastest">, string> = {
  fewest_stops: "Fewest stops",
  lowest_fuel: "Lowest fuel (least driving)",
  accessible: "Most accessible",
  balanced: "Balance time and distance",
};

/** Currencies written with a plain "$", as the card's budget check writes them. */
const DOLLARS = new Set(["CAD", "USD", "AUD", "NZD"]);

/** Leaves out a detail that only repeats what was searched for ("pharmacy · pharmacy"). */
const differs = (a: string | null | undefined, b: string | null) =>
  !!a && a.trim().toLowerCase() !== (b ?? "").trim().toLowerCase();

/** "17:00" → "5:00 pm", like the times shown everywhere else. */
const twelveHour = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
};

/** The plan's constraints in a line: "Arrive by 5:00 pm (must) · Open on arrival (prefer)". */
function constraintsOf(plan: PlanView): string[] {
  const c = plan.constraints;
  const out: string[] = [];
  if (c.arrive_by) out.push(`Arrive by ${twelveHour(c.arrive_by.time)} (${c.arrive_by.strength})`);
  if (c.max_detour_minutes)
    out.push(
      `At most ${c.max_detour_minutes.minutes} min extra (${c.max_detour_minutes.strength})`,
    );
  if (c.open_on_arrival !== "ignore") out.push(`Stops open on arrival (${c.open_on_arrival})`);
  for (const a of c.avoid) out.push(a === "tolls" ? "No tolls" : "No highways");
  if (c.wheelchair_parking !== "ignore") out.push(`Wheelchair parking (${c.wheelchair_parking})`);
  if (c.fuel_type) out.push(`Sells ${FUEL[c.fuel_type.type]} (${c.fuel_type.strength})`);
  if (c.ev_connector)
    out.push(`${PLUG[c.ev_connector.type]} charging (${c.ev_connector.strength})`);
  if (c.budget) {
    const { amount, currency, people, strength } = c.budget;
    const sum = DOLLARS.has(currency) ? `$${amount}` : `${amount} ${currency}`;
    out.push(`Budget ${sum}${people > 1 ? ` for ${people}` : ""} (${strength})`);
  }
  if (plan.order === "flexible") out.push("Any order");
  if (plan.objective !== "fastest") out.push(OBJECTIVE[plan.objective]);
  return out;
}

const MARK = { pending: "○", found: "✓", chosen: "✓", skipped: "–" } as const;
const STATUS_TEXT = {
  pending: " (not found yet)",
  found: " (found)",
  chosen: " (found)",
  skipped: " (left out)",
} as const;

/**
 * "What I understood": the typed plan the planner wrote before looking anything
 * up, and how far each slot has got. Collapsed once a trip is proposed, since
 * the proposal card then shows the same stops in full.
 */
export function PlanSummary({ plan, collapsed }: { plan: PlanView; collapsed: boolean }) {
  return (
    <details className="plan" open={!collapsed}>
      <summary>
        What I understood{plan.version > 1 ? ` (revised ${plan.version - 1}×)` : ""}:{" "}
        <span className="plan__summary">{plan.summary}</span>
      </summary>
      <ol className="plan__slots">
        {plan.slots.map((s) => (
          <li key={s.slot} className={`plan__slot plan__slot--${s.status}`}>
            <span className="plan__mark" aria-hidden="true">
              {MARK[s.status]}
            </span>
            <span className="plan__role">{ROLE[s.role]}</span>
            <span className="plan__what">
              {s.source === "here" ? "Your location" : s.query}
              {s.kind && differs(kindLabel(s.kind), s.query) && (
                <span className="plan__kind"> · {kindLabel(s.kind)}</span>
              )}
              {s.source !== "here" && differs(s.place, s.query) && (
                <span className="plan__place"> → {s.place}</span>
              )}
              {!s.required && <span className="plan__kind"> · if there's time</span>}
              {s.visit_minutes !== null && (
                <span className="plan__kind"> · {s.visit_minutes} min there</span>
              )}
              <span className="visually-hidden">{STATUS_TEXT[s.status]}</span>
            </span>
          </li>
        ))}
      </ol>
      <p className="plan__mode">{[MODE[plan.mode], ...constraintsOf(plan)].join(" · ")}</p>
    </details>
  );
}
