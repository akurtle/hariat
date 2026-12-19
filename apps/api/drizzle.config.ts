import { defineConfig } from "drizzle-kit";
import { loadDotEnv } from "./src/config";

loadDotEnv();

// Migrations run as the migrator role (DDL). The API itself uses DATABASE_URL (DML only).
const url = process.env.DATABASE_URL_MIGRATOR;
if (!url) throw new Error("DATABASE_URL_MIGRATOR is not set (see .env.example)");

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dbCredentials: { url },
  strict: true,
  verbose: true,
});
