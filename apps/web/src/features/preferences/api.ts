import type { Preference, PreferenceKey, PreferenceList, PreferenceSetting } from "@hariat/shared";
import { config } from "@/config/env";
import { requestJson } from "@/lib/http";

// Quick database calls, like saved trips.
const opts = { timeoutMs: config.trips.timeoutMs, service: "saved preferences" };

export const listPreferences = () =>
  requestJson<PreferenceList>("GET", "/api/preferences", undefined, opts);

export const savePreference = (setting: PreferenceSetting) =>
  requestJson<Preference>("PUT", `/api/preferences/${setting.key}`, { value: setting.value }, opts);

export const deletePreference = (key: PreferenceKey) =>
  requestJson<void>("DELETE", `/api/preferences/${key}`, undefined, opts);

export const deleteAllPreferences = () =>
  requestJson<{ deleted: number }>("DELETE", "/api/preferences", undefined, opts);
