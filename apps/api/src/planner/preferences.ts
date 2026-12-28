import {
  preferenceLabel,
  type PlanPreferenceUse,
  type PlanView,
  type PreferenceSetting,
} from "@hariat/shared";

/**
 * Saved preferences in the planner (capability D, DECISIONS 17).
 *
 * The model reads them with each message and writes them into the plan, because only it can
 * tell when the traveller overrides one ("take the highway this time"). Code then checks the
 * plan against them: which ones apply to this trip, and whether the plan uses each. The app
 * shows that, so a preference the model dropped is visible rather than silently lost.
 */

/** How the model should write each setting into draft_plan, in its own field names. */
function planField(p: PreferenceSetting): string {
  switch (p.key) {
    case "travel_mode":
      return `mode ${p.value}`;
    case "avoid_tolls":
      return "avoid tolls (driving)";
    case "avoid_highways":
      return "avoid highways (driving)";
    case "wheelchair_parking":
      return `wheelchair_parking ${p.value} (driving)`;
    case "fuel_type":
      return `fuel_type ${p.value}, must (with a fuel stop)`;
    case "ev_connector":
      return `ev_connector ${p.value}, must (with an ev_charging stop)`;
    case "objective":
      return `objective ${p.value}`;
  }
}

/**
 * The line added to the traveller's message. Every value comes from an enum, so nothing a
 * person or a place wrote reaches the model this way. Null when there are none.
 */
export function preferencesContext(prefs: PreferenceSetting[]): string | null {
  if (!prefs.length) return null;
  return `The traveller's saved preferences: ${prefs.map(planField).join("; ")}.`;
}

const STRENGTH = { ignore: 0, prefer: 1, must: 2 } as const;

/** Whether the preference has anything to do with this trip, and whether the plan uses it. */
function check(p: PreferenceSetting, plan: PlanView): { applies: boolean; used: boolean } {
  const drive = plan.mode === "drive";
  const c = plan.constraints;
  const hasKind = (kind: string) => plan.slots.some((s) => s.kind === kind);
  switch (p.key) {
    case "travel_mode":
      return { applies: true, used: plan.mode === p.value };
    case "avoid_tolls":
      return { applies: drive, used: c.avoid.includes("tolls") };
    case "avoid_highways":
      return { applies: drive, used: c.avoid.includes("highways") };
    case "wheelchair_parking":
      return {
        applies: drive,
        used: STRENGTH[c.wheelchair_parking] >= STRENGTH[p.value],
      };
    case "fuel_type":
      return { applies: hasKind("fuel"), used: c.fuel_type?.type === p.value };
    case "ev_connector":
      return { applies: hasKind("ev_charging"), used: c.ev_connector?.type === p.value };
    case "objective":
      return {
        applies: p.value !== "lowest_fuel" || drive,
        used: plan.objective === p.value,
      };
  }
}

/** The saved preferences that apply to this plan, each marked used or not. */
export function preferenceUses(prefs: PreferenceSetting[], plan: PlanView): PlanPreferenceUse[] {
  return prefs.flatMap((p) => {
    const { applies, used } = check(p, plan);
    return applies ? [{ key: p.key, label: preferenceLabel(p), used }] : [];
  });
}
