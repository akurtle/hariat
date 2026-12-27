import {
  EV_CONNECTOR_LABELS,
  EV_CONNECTORS,
  FUEL_TYPE_LABELS,
  FUEL_TYPES,
  OBJECTIVE_LABELS,
  PreferenceSetting,
  TRAVEL_MODE_LABELS,
  TRIP_OBJECTIVES,
  TravelMode,
  type PreferenceKey,
} from "@hariat/shared";
import { NoteList } from "@/features/notes/components/NoteList";
import type { PreferencesState } from "../usePreferences";
import { lastUsed } from "../lastUsed";
import "../preferences.css";

interface Choice {
  key: PreferenceKey;
  label: string;
  /** What "nothing saved" is called in the list. */
  none: string;
  options: { value: string; label: string }[];
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Settings picked from a list. The avoid settings are checkboxes, below. */
const CHOICES: Choice[] = [
  {
    key: "travel_mode",
    label: "Travel mode",
    none: "Ask each time",
    options: TravelMode.options.map((m) => ({ value: m, label: TRAVEL_MODE_LABELS[m] })),
  },
  {
    key: "objective",
    label: "Plan for",
    none: "Fastest (default)",
    options: TRIP_OBJECTIVES.filter((o) => o !== "fastest").map((o) => ({
      value: o,
      label: OBJECTIVE_LABELS[o],
    })),
  },
  {
    key: "wheelchair_parking",
    label: "Wheelchair-accessible parking",
    none: "Not needed",
    options: [
      { value: "prefer", label: "Preferred" },
      { value: "must", label: "Required" },
    ],
  },
  {
    key: "fuel_type",
    label: "Fuel my car takes",
    none: "No preference",
    // Capitalised in a list of its own; the plan writes them mid-sentence.
    options: FUEL_TYPES.map((f) => ({ value: f, label: capitalize(FUEL_TYPE_LABELS[f]) })),
  },
  {
    key: "ev_connector",
    label: "My charger plug",
    none: "No preference",
    options: EV_CONNECTORS.map((c) => ({ value: c, label: EV_CONNECTOR_LABELS[c] })),
  },
];

const AVOIDS: { key: "avoid_tolls" | "avoid_highways"; label: string }[] = [
  { key: "avoid_tolls", label: "Avoid tolls" },
  { key: "avoid_highways", label: "Avoid highways" },
];

/**
 * The traveller's saved preferences: view, change and delete each, or delete them all.
 * Each change saves at once and applies from the planner's next message.
 */
export function PreferencesView({ prefs }: { prefs: PreferencesState }) {
  const { saved, error, busy, status } = prefs;
  const valueOf = (key: PreferenceKey) => {
    const p = saved?.find((x) => x.key === key);
    return p ? String(p.value) : "";
  };
  /** When a trip last used it, so an old setting is easy to spot. Nothing if it isn't set. */
  const usedLine = (key: PreferenceKey) => {
    const p = saved?.find((x) => x.key === key);
    return p && <span className="prefs__used">{lastUsed(p.lastUsedAt)}</span>;
  };
  const choose = (key: PreferenceKey, value: string) => {
    if (!value) return void prefs.change(key, null);
    const setting = PreferenceSetting.safeParse({ key, value });
    if (setting.success) void prefs.change(key, setting.data);
  };
  const removeAll = () => {
    if (window.confirm("Delete all your saved preferences?")) void prefs.removeAll();
  };

  return (
    <div className="prefs">
      <h2 className="prefs__heading">Preferences</h2>
      <p className="prefs__intro">
        The planner applies these to every trip unless you say otherwise in your message (“take the
        highway this time”). Only what you set here is saved; nothing is learned from your trips.
      </p>

      {error && <p className="notice notice--error">{error}</p>}
      {!saved && !error && <p className="prefs__intro">Loading your preferences…</p>}

      {saved && (
        <form className="prefs__form" onSubmit={(e) => e.preventDefault()}>
          {CHOICES.map((c) => (
            <label key={c.key} className="prefs__row">
              <span className="prefs__label">
                {c.label}
                {usedLine(c.key)}
              </span>
              <select
                className="prefs__select"
                value={valueOf(c.key)}
                disabled={busy !== null}
                onChange={(e) => choose(c.key, e.target.value)}
              >
                <option value="">{c.none}</option>
                {c.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <fieldset className="prefs__avoid">
            <legend className="prefs__label">When driving</legend>
            {AVOIDS.map((a) => (
              <label key={a.key} className="prefs__check">
                <input
                  type="checkbox"
                  checked={valueOf(a.key) === "true"}
                  disabled={busy !== null}
                  onChange={(e) =>
                    void prefs.change(a.key, e.target.checked ? { key: a.key, value: true } : null)
                  }
                />
                {a.label}
                {usedLine(a.key)}
              </label>
            ))}
          </fieldset>
        </form>
      )}

      <p className="prefs__status" role="status">
        {busy ? "Saving…" : status}
      </p>

      {saved && saved.length > 0 && (
        <button
          type="button"
          className="text-button prefs__clear"
          onClick={removeAll}
          disabled={busy !== null}
        >
          Delete all preferences
        </button>
      )}

      <NoteList />
    </div>
  );
}
