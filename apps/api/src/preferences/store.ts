import {
  PREFERENCE_KEYS,
  PreferenceSetting,
  type Preference,
  type PreferenceKey,
} from "@hariat/shared";
import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "../db/client";
import { preferences } from "../db/schema";

/**
 * One user's saved preferences (capability D, DECISIONS 40). Postgres in the app; a fake in tests.
 */
export interface PreferenceStore {
  /** In PREFERENCE_KEYS order. */
  list(): Promise<Preference[]>;
  /** Creates or replaces the setting for its key. */
  set(setting: PreferenceSetting): Promise<Preference>;
  /** True if there was one to delete. */
  remove(key: PreferenceKey): Promise<boolean>;
  /** Notes that a proposed trip used these. */
  used(keys: PreferenceKey[]): Promise<void>;
  /** How many were deleted. */
  clear(): Promise<number>;
}

const order = (a: Preference, b: Preference) =>
  PREFERENCE_KEYS.indexOf(a.key) - PREFERENCE_KEYS.indexOf(b.key);

export function createDbPreferenceStore(db: Db, owner: string): PreferenceStore {
  return {
    async list() {
      const rows = await db
        .select({
          key: preferences.key,
          value: preferences.value,
          updatedAt: preferences.updatedAt,
          lastUsedAt: preferences.lastUsedAt,
        })
        .from(preferences)
        .where(eq(preferences.userId, owner));
      // Read defensively: a row an older version wrote that no longer fits is skipped.
      return rows
        .flatMap((r) => {
          const s = PreferenceSetting.safeParse({ key: r.key, value: r.value });
          const lastUsedAt = r.lastUsedAt?.toISOString() ?? null;
          return s.success ? [{ ...s.data, updatedAt: r.updatedAt.toISOString(), lastUsedAt }] : [];
        })
        .sort(order);
    },

    async set(setting) {
      const now = new Date();
      const [row] = await db
        .insert(preferences)
        .values({ userId: owner, key: setting.key, value: setting.value })
        .onConflictDoUpdate({
          target: [preferences.userId, preferences.key],
          set: { value: setting.value, updatedAt: now, lastUsedAt: null },
        })
        .returning({ updatedAt: preferences.updatedAt });
      return { ...setting, updatedAt: (row?.updatedAt ?? now).toISOString(), lastUsedAt: null };
    },

    async used(keys) {
      if (!keys.length) return;
      await db
        .update(preferences)
        .set({ lastUsedAt: new Date() })
        .where(and(eq(preferences.userId, owner), inArray(preferences.key, keys)));
    },

    async remove(key) {
      const deleted = await db
        .delete(preferences)
        .where(and(eq(preferences.userId, owner), eq(preferences.key, key)))
        .returning({ id: preferences.id });
      return deleted.length > 0;
    },

    async clear() {
      const deleted = await db
        .delete(preferences)
        .where(eq(preferences.userId, owner))
        .returning({ id: preferences.id });
      return deleted.length;
    },
  };
}

/** An in-memory store, for tests and the eval. */
export function createMemoryPreferenceStore(initial: PreferenceSetting[] = []): PreferenceStore {
  const saved = new Map<PreferenceKey, Preference>();
  const stamp = () => new Date().toISOString();
  for (const s of initial) {
    saved.set(s.key, { ...s, updatedAt: stamp(), lastUsedAt: null });
  }
  return {
    list: async () => [...saved.values()].sort(order),
    set: async (s) => {
      const p: Preference = { ...s, updatedAt: stamp(), lastUsedAt: null };
      saved.set(s.key, p);
      return p;
    },
    remove: async (key) => saved.delete(key),
    used: async (keys) => {
      for (const key of keys) {
        const p = saved.get(key);
        if (p) saved.set(key, { ...p, lastUsedAt: stamp() });
      }
    },
    clear: async () => {
      const n = saved.size;
      saved.clear();
      return n;
    },
  };
}
