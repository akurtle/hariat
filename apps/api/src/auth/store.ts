import { randomUUID } from "node:crypto";
import { and, eq, gt, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { authSessions, users } from "../db/schema";

/** Accounts and sign-ins. Postgres in the app; in memory for tests. Emails are lower case. */
export interface AuthStore {
  /** The new user's id, or undefined if the email is taken. */
  createUser(email: string, passwordHash: string): Promise<string | undefined>;
  /** Gives a guest an email and a password. False if the email is taken. */
  claimGuest(userId: string, email: string, passwordHash: string): Promise<boolean>;
  findUser(email: string): Promise<{ id: string; passwordHash: string } | undefined>;
  passwordHash(userId: string): Promise<string | undefined>;
  /** Everything the user owns goes too (ON DELETE CASCADE). */
  deleteUser(userId: string): Promise<void>;
  createSession(userId: string, tokenHash: string, expiresAt: Date): Promise<void>;
  /** The user of a session that hasn't expired. */
  findSession(tokenHash: string, now: Date): Promise<{ id: string; email: string } | undefined>;
  deleteSession(tokenHash: string): Promise<void>;
}

export function createDbAuthStore(db: Db): AuthStore {
  return {
    async createUser(email, passwordHash) {
      const [row] = await db
        .insert(users)
        .values({ email, passwordHash })
        .onConflictDoNothing()
        .returning({ id: users.id });
      return row?.id;
    },
    async claimGuest(userId, email, passwordHash) {
      const [taken] = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(sql`lower(${users.email})`, email));
      if (taken) return false;
      // Two sign-ups at once: the unique index refuses the second.
      const claimed = await db
        .update(users)
        .set({ email, passwordHash })
        .where(eq(users.id, userId))
        .returning({ id: users.id });
      return claimed.length === 1;
    },
    async findUser(email) {
      const [row] = await db
        .select({ id: users.id, passwordHash: users.passwordHash })
        .from(users)
        .where(eq(sql`lower(${users.email})`, email));
      return row;
    },
    async passwordHash(userId) {
      const [row] = await db
        .select({ hash: users.passwordHash })
        .from(users)
        .where(eq(users.id, userId));
      return row?.hash;
    },
    async deleteUser(userId) {
      await db.delete(users).where(eq(users.id, userId));
    },
    async createSession(userId, tokenHash, expiresAt) {
      await db.insert(authSessions).values({ userId, tokenHash, expiresAt });
    },
    async findSession(tokenHash, now) {
      const [row] = await db
        .select({ id: users.id, email: users.email })
        .from(authSessions)
        .innerJoin(users, eq(users.id, authSessions.userId))
        .where(and(eq(authSessions.tokenHash, tokenHash), gt(authSessions.expiresAt, now)));
      return row;
    },
    async deleteSession(tokenHash) {
      await db.delete(authSessions).where(eq(authSessions.tokenHash, tokenHash));
    },
  };
}

export function createMemoryAuthStore(): AuthStore {
  const byId = new Map<string, { id: string; email: string; passwordHash: string }>();
  const sessions = new Map<string, { userId: string; expiresAt: Date }>();
  const byEmail = (email: string) => [...byId.values()].find((u) => u.email === email);
  return {
    async createUser(email, passwordHash) {
      if (byEmail(email)) return undefined;
      const id = randomUUID();
      byId.set(id, { id, email, passwordHash });
      return id;
    },
    async claimGuest(id, email, passwordHash) {
      if (byEmail(email) || !byId.has(id)) return false;
      byId.set(id, { id, email, passwordHash });
      return true;
    },
    findUser: async (email) => byEmail(email),
    passwordHash: async (id) => byId.get(id)?.passwordHash,
    async deleteUser(id) {
      byId.delete(id);
      for (const [hash, s] of sessions) if (s.userId === id) sessions.delete(hash);
    },
    async createSession(userId, tokenHash, expiresAt) {
      sessions.set(tokenHash, { userId, expiresAt });
    },
    async findSession(tokenHash, now) {
      const s = sessions.get(tokenHash);
      const user = s && s.expiresAt > now ? byId.get(s.userId) : undefined;
      return user && { id: user.id, email: user.email };
    },
    async deleteSession(tokenHash) {
      sessions.delete(tokenHash);
    },
  };
}
