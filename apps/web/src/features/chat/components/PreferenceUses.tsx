import type { PlanPreferenceUse } from "@hariat/shared";

/**
 * The saved preferences that apply to this trip, and whether the plan uses each: the server
 * checks the plan against them, so one the planner left out shows as "not used".
 */
export function PreferenceUses({ uses }: { uses: PlanPreferenceUse[] }) {
  const used = uses.filter((u) => u.used);
  const unused = uses.filter((u) => !u.used);
  return (
    <section className="pref-uses" aria-label="Your saved preferences">
      {used.length > 0 && (
        <p className="pref-uses__line">
          <span className="pref-uses__head">Using your preferences:</span>{" "}
          {used.map((u) => (
            <span key={u.key} className="pref-chip">
              ✓ {u.label}
            </span>
          ))}
        </p>
      )}
      {unused.length > 0 && (
        <p className="pref-uses__line">
          <span className="pref-uses__head">Not used this time:</span>{" "}
          {unused.map((u) => (
            <span key={u.key} className="pref-chip pref-chip--unused">
              {u.label}
            </span>
          ))}
        </p>
      )}
    </section>
  );
}
