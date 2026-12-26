import {
  PREFERENCE_KEYS,
  PreferenceSetting,
  type Preference,
  type PreferenceKey,
} from "@hariat/shared";
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { ensureDemoUserId, findDemoUserId } from "../db/demoUser";
import { preferences } from "../db/schema";

/**
 * Saved preferences (capability D, DECISIONS 40). One shared demo user until sign-in exists,
 * like saved trips. Postgres in the app; a fake in tests.
 */
export interface PreferenceStore {
  /** In PREFERENCE_KEYS order. */
  list(): Promise<Preference[]>;
  /** Creates or replaces the setting for its key. */
  set(setting: PreferenceSetting): Promise<Preference>;
  /** True if there was one to delete. */
  remove(key: PreferenceKey): Promise<boolean>;
  /** How many were deleted. */
  clear(): Promise<number>;
}

const order = (a: Preference, b: Preference) =>
  PREFERENCE_KEYS.indexOf(a.key) - PREFERENCE_KEYS.indexOf(b.key);

export function createDbPreferenceStore(db: Db): PreferenceStore {
  return {
    async list() {
      const owner = await findDemoUserId(db);
      if (!owner) return [];
      const rows = await db
        .select({
          key: preferences.key,
          value: preferences.value,
          updatedAt: preferences.updatedAt,
        })
        .from(preferences)
        .where(eq(preferences.userId, owner));
      // Read defensively: a row an older version wrote that no longer fits is skipped.
      return rows
        .flatMap((r) => {
          const s = PreferenceSetting.safeParse({ key: r.key, value: r.value });
          return s.success ? [{ ...s.data, updatedAt: r.updatedAt.toISOString() }] : [];
        })
        .sort(order);
    },

    async set(setting) {
      const owner = await ensureDemoUserId(db);
      const now = new Date();
      const [row] = await db
        .insert(preferences)
        .values({ userId: owner, key: setting.key, value: setting.value })
        .onConflictDoUpdate({
          target: [preferences.userId, preferences.key],
          set: { value: setting.value, updatedAt: now },
        })
        .returning({ updatedAt: preferences.updatedAt });
      return { ...setting, updatedAt: (row?.updatedAt ?? now).toISOString() };
    },

    async remove(key) {
      const owner = await findDemoUserId(db);
      if (!owner) return false;
      const deleted = await db
        .delete(preferences)
        .where(and(eq(preferences.userId, owner), eq(preferences.key, key)))
        .returning({ id: preferences.id });
      return deleted.length > 0;
    },

    async clear() {
      const owner = await findDemoUserId(db);
      if (!owner) return 0;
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
  for (const s of initial) saved.set(s.key, { ...s, updatedAt: stamp() });
  return {
    list: async () => [...saved.values()].sort(order),
    set: async (s) => {
      const p = { ...s, updatedAt: stamp() } as Preference;
      saved.set(s.key, p);
      return p;
    },
    remove: async (key) => saved.delete(key),
    clear: async () => {
      const n = saved.size;
      saved.clear();
      return n;
    },
  };
}
