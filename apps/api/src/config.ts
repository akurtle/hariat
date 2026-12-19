import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";

/** Repo-root .env (apps/api/src -> ../../../.env). Real environment variables always win. */
export const ROOT_ENV_PATH = fileURLToPath(new URL("../../../.env", import.meta.url));

export function loadDotEnv(path = ROOT_ENV_PATH): void {
  if (!existsSync(path)) return;
  // process.loadEnvFile does not override variables that are already set.
  process.loadEnvFile(path);
}

const emptyToUndefined = (v: unknown) => (v === "" ? undefined : v);
const optionalString = z.preprocess(emptyToUndefined, z.string().optional());

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    WEB_ORIGIN: z.url().default("http://localhost:5173"),
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
      .default("info"),

    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),

    SESSION_SECRET: z.string().min(32, "must be at least 32 characters"),

    MAPS_PROVIDER: z.enum(["google", "fixture"]).default("fixture"),
    GOOGLE_SERVER_KEY: optionalString,

    MODEL_PROVIDER: z.enum(["anthropic", "scripted"]).default("scripted"),
    // Optional: `ant auth login` credentials are picked up by the SDK without a key.
    ANTHROPIC_API_KEY: optionalString,

    FAULT_INJECT: optionalString,
    TRACE_CONTENT: z.stringbool().default(false),
    ENABLE_SIM: z.stringbool().default(false),
  })
  .superRefine((env, ctx) => {
    if (env.MAPS_PROVIDER === "google" && !env.GOOGLE_SERVER_KEY) {
      ctx.addIssue({
        code: "custom",
        path: ["GOOGLE_SERVER_KEY"],
        message: "required when MAPS_PROVIDER=google",
      });
    }
    if (env.NODE_ENV === "production") {
      if (env.ENABLE_SIM) {
        ctx.addIssue({
          code: "custom",
          path: ["ENABLE_SIM"],
          message: "must be false in production",
        });
      }
      if (env.FAULT_INJECT) {
        ctx.addIssue({
          code: "custom",
          path: ["FAULT_INJECT"],
          message: "must be unset in production",
        });
      }
      if (env.TRACE_CONTENT) {
        ctx.addIssue({
          code: "custom",
          path: ["TRACE_CONTENT"],
          message: "must be false in production",
        });
      }
    }
  });

export type Config = z.infer<typeof EnvSchema>;

export class ConfigError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid environment configuration:\n${issues.map((i) => `  - ${i}`).join("\n")}`);
    this.name = "ConfigError";
  }
}

/**
 * Parse and validate configuration. Pure: pass an env object in tests.
 * Error messages name the variable and the rule, never the value (values may be secrets).
 */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const result = EnvSchema.safeParse(env);
  if (!result.success) {
    throw new ConfigError(
      result.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`),
    );
  }
  return result.data;
}
