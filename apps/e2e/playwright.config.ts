import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import { API_PORT, FAKES_URL, WEB_PORT, WEB_URL } from "./ports";

const ENV_FILE = fileURLToPath(new URL("../../.env", import.meta.url));
if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

/**
 * The servers get the .env's database, and nothing else of it that matters: every outside
 * service points at fakes.ts and every key is a made-up one, so a run can't spend money or
 * send anything out, whatever is in .env.
 */
const env = {
  ...(process.env as Record<string, string>),
  NODE_ENV: "test",
  API_PORT: String(API_PORT),
  WEB_ORIGIN: WEB_URL,
  MODEL_PROVIDER: "anthropic",
  ANTHROPIC_API_KEY: "e2e-not-a-key",
  ANTHROPIC_AUTH_TOKEN: "",
  ANTHROPIC_BASE_URL: FAKES_URL,
  PLAN_WARMUP: "off",
  // Long enough for a scripted answer, short enough that the "model is down" test is quick.
  AI_TIMEOUT_MS: "3000",
  ROUTING_PROVIDER: "google",
  GOOGLE_ROUTES_API_KEY: "e2e-not-a-key",
  ROUTES_URL: `${FAKES_URL}/routes`,
  MATRIX_URL: `${FAKES_URL}/matrix`,
  PLACES_PROVIDER: "photon",
  GOOGLE_PLACES_API_KEY: "e2e-not-a-key",
  PLACES_URL: `${FAKES_URL}/places`,
  GEOCODER_URL: `${FAKES_URL}/photon`,
  FAULT_INJECT: "",
  DEMO_USER: "off",
  SIM_DISRUPTIONS: "off",
  TRACE_VIEWER: "off",
  // Every test comes from the same address.
  AUTH_RATE_LIMIT: "1000",
  PLAN_RATE_LIMIT: "1000",
  AI_DAILY_TOKENS_GUEST: "100000000",
  VITE_MAP_CENTER: "-52.7126,47.5615",
  VITE_DEMO_TOOLS: "off",
  VITE_VOICE_LANG: "en-CA",
};

// --bypass-lock: a `vite preview` of yours may be running; this one has its own port and folder.
const web = "pnpm --filter @hariat/web exec vite";
export default defineConfig({
  testDir: "tests",
  fullyParallel: true,
  workers: 3,
  forbidOnly: !!process.env.CI,
  // No retries: a test that only passes sometimes is a bug to look at.
  retries: 0,
  timeout: 45_000,
  reporter: [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: WEB_URL,
    locale: "en-CA",
    timezoneId: "America/St_Johns",
    trace: "retain-on-failure",
  },
  webServer: [
    { command: "pnpm fakes", url: `${FAKES_URL}/health`, env },
    {
      command: "pnpm --filter @hariat/api exec tsx src/server.ts",
      url: `http://127.0.0.1:${API_PORT}/api/health/ready`,
      env,
    },
    {
      command: `${web} build --outDir ../e2e/dist --emptyOutDir && ${web} preview --outDir ../e2e/dist --bypass-lock`,
      port: WEB_PORT,
      timeout: 90_000,
      env,
    },
  ],
});
