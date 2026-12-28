import type { Preference, PreferenceKey, PreferenceSetting } from "@hariat/shared";
import { useCallback, useEffect, useState } from "react";
import { deleteAllPreferences, deletePreference, listPreferences, savePreference } from "./api";

export interface PreferencesState {
  /** Null until the first load. */
  saved: Preference[] | null;
  error: string | null;
  /** The key being saved or deleted, or "all" for Delete all. */
  busy: PreferenceKey | "all" | null;
  /** The last change that went through, for a short "Saved" line. */
  status: string | null;
  /** Saves a setting, or deletes it when the value is null ("no preference"). */
  change: (key: PreferenceKey, setting: PreferenceSetting | null) => Promise<void>;
  removeAll: () => Promise<void>;
  /** Forgets what was loaded (another person is using the app now). */
  reset: () => void;
}

const message = (err: unknown) => (err instanceof Error ? err.message : "Something went wrong.");

export function usePreferences(active: boolean): PreferencesState {
  const [saved, setSaved] = useState<Preference[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<PreferencesState["busy"]>(null);
  const [status, setStatus] = useState<string | null>(null);

  // Load whenever the tab is opened, so it always shows what the planner will use.
  useEffect(() => {
    if (!active) return;
    let stale = false;
    listPreferences().then(
      (r) => {
        if (stale) return;
        setSaved(r.preferences);
        setError(null);
      },
      (err: unknown) => !stale && setError(message(err)),
    );
    return () => {
      stale = true;
    };
  }, [active]);

  const change = useCallback(async (key: PreferenceKey, setting: PreferenceSetting | null) => {
    setBusy(key);
    setError(null);
    setStatus(null);
    try {
      if (setting) {
        const p = await savePreference(setting);
        setSaved((list) => [...(list ?? []).filter((x) => x.key !== key), p]);
        setStatus("Saved. The planner uses it from your next message.");
      } else {
        // Already gone (deleted in another tab) is what was asked for.
        await deletePreference(key).catch((err: unknown) => {
          if ((err as { status?: number }).status !== 404) throw err;
        });
        setSaved((list) => (list ?? []).filter((x) => x.key !== key));
        setStatus("Deleted. The planner no longer uses it.");
      }
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(null);
    }
  }, []);

  const removeAll = useCallback(async () => {
    setBusy("all");
    setError(null);
    setStatus(null);
    try {
      await deleteAllPreferences();
      setSaved([]);
      setStatus("All preferences deleted.");
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(null);
    }
  }, []);

  const reset = useCallback(() => {
    setSaved(null);
    setError(null);
    setStatus(null);
  }, []);

  return { saved, error, busy, status, change, removeAll, reset };
}
