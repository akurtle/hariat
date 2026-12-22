import { eq, sql } from "drizzle-orm";
import type { Db } from "./client";
import { users } from "./schema";

/**
 * Until sign-in exists, saved trips belong to one demo user (see DECISIONS.md,
 * "Saved trips belong to a demo user for now"). Its password hash can never match.
 */
export const DEMO_USER_EMAIL = "demo@hariat.local";

/** The demo user's id, or undefined if nothing has been saved yet. */
export async function findDemoUserId(db: Db): Promise<string | undefined> {
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(sql`lower(${users.email})`, DEMO_USER_EMAIL));
  return row?.id;
}

/** The demo user's id, creating the user on first use. */
export async function ensureDemoUserId(db: Db): Promise<string> {
  await db
    .insert(users)
    .values({ email: DEMO_USER_EMAIL, passwordHash: "!", displayName: "Demo traveller" })
    .onConflictDoNothing();
  const id = await findDemoUserId(db);
  if (!id) throw new Error("demo user missing");
  return id;
}
