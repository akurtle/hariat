/**
 * Seeds a local demo user. Idempotent (safe to run repeatedly). Refuses to run in production.
 *   pnpm --filter @hariat/api db:seed
 * Login: demo@example.com / value of SEED_DEMO_PASSWORD (default below, local dev only).
 */
import argon2 from "argon2";
import { loadConfig, loadDotEnv } from "../config";
import { createDb } from "./client";
import { users } from "./schema";

loadDotEnv();
const config = loadConfig();
if (config.NODE_ENV === "production") {
  console.error("Refusing to seed demo data in production.");
  process.exit(1);
}

const DEMO_EMAIL = "demo@example.com";
const DEMO_PASSWORD = process.env.SEED_DEMO_PASSWORD || "hariat-demo-2026";

const database = createDb(config.DATABASE_URL);
try {
  const passwordHash = await argon2.hash(DEMO_PASSWORD, { type: argon2.argon2id });
  const inserted = await database.db
    .insert(users)
    .values({ email: DEMO_EMAIL, passwordHash, displayName: "Demo User" })
    .onConflictDoNothing()
    .returning({ id: users.id });

  console.log(
    inserted.length > 0
      ? `Seeded demo user ${DEMO_EMAIL}`
      : `Demo user ${DEMO_EMAIL} already exists (unchanged)`,
  );
} finally {
  await database.close();
}
