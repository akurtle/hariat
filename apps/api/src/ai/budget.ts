import { sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { aiUsage } from "../db/schema";

/** Who spends: the signed-in user, or a guest counted by their address. */
export interface Spender {
  userId?: string;
  /** A temporary account. Counted by address, or each new one would get a new budget. */
  guest?: boolean;
  ip?: string;
}

/** Model tokens per person per day (UTC). */
export interface TokenBudget {
  /** False once today's tokens are used up. Checked before a turn, not during it. */
  allows(who: Spender): Promise<boolean>;
  spend(who: Spender, tokens: number): Promise<void>;
}

/** Tokens used per user per day. Postgres in the app; in memory for tests. */
export interface UsageStore {
  used(userId: string, day: string): Promise<number>;
  add(userId: string, day: string, tokens: number): Promise<void>;
}

export interface BudgetOptions {
  /** 0 = no limit. */
  perUser: number;
  perGuest: number;
  store: UsageStore;
  now?: () => Date;
}

export interface TokenCounts {
  tokensIn?: number | undefined;
  tokensOut?: number | undefined;
  cacheWriteTokens?: number | undefined;
}

/**
 * What a call counts for. Tokens read from the prompt cache are left out: they cost a
 * twentieth of the others, and every turn reads the same long prompt.
 */
export const billable = (t: TokenCounts) =>
  (t.tokensIn ?? 0) + (t.tokensOut ?? 0) + (t.cacheWriteTokens ?? 0);

const dayOf = (at: Date) => at.toISOString().slice(0, 10);

export function createTokenBudget(opts: BudgetOptions): TokenBudget {
  const { perUser, perGuest, store, now = () => new Date() } = opts;
  // Guests' use stays in memory: an address is personal, and not worth a table.
  let guests = { day: "", used: new Map<string, number>() };
  const today = () => {
    const day = dayOf(now());
    if (guests.day !== day) guests = { day, used: new Map() };
    return day;
  };

  return {
    async allows({ userId, guest, ip }) {
      const day = today();
      if (userId && !guest) return perUser === 0 || (await store.used(userId, day)) < perUser;
      return perGuest === 0 || (guests.used.get(ip ?? "") ?? 0) < perGuest;
    },
    async spend({ userId, guest, ip }, tokens) {
      const day = today();
      if (tokens <= 0) return;
      if (userId && !guest) await store.add(userId, day, tokens);
      else guests.used.set(ip ?? "", (guests.used.get(ip ?? "") ?? 0) + tokens);
    },
  };
}

export function createDbUsageStore(db: Db): UsageStore {
  return {
    async used(userId, day) {
      const [row] = await db
        .select({ tokens: aiUsage.tokens })
        .from(aiUsage)
        .where(sql`${aiUsage.userId} = ${userId} and ${aiUsage.day} = ${day}`);
      return row?.tokens ?? 0;
    },
    async add(userId, day, tokens) {
      // Added in the database, so two turns finishing at once both count.
      await db
        .insert(aiUsage)
        .values({ userId, day, tokens })
        .onConflictDoUpdate({
          target: [aiUsage.userId, aiUsage.day],
          set: { tokens: sql`${aiUsage.tokens} + excluded.tokens` },
        });
    },
  };
}

export function createMemoryUsageStore(): UsageStore {
  const used = new Map<string, number>();
  return {
    used: async (userId, day) => used.get(`${userId}:${day}`) ?? 0,
    add: async (userId, day, tokens) => {
      const key = `${userId}:${day}`;
      used.set(key, (used.get(key) ?? 0) + tokens);
    },
  };
}
