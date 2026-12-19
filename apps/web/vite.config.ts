import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

// One .env for the whole repo, at the root. VITE_* variables reach the browser.
const ENV_DIR = "../..";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ENV_DIR, "");
  if (!env.API_PORT) throw new Error("API_PORT is not set (see .env.example)");
  if (!env.WEB_ORIGIN) throw new Error("WEB_ORIGIN is not set (see .env.example)");

  return {
    envDir: ENV_DIR,
    plugins: [react()],
    server: {
      port: Number(new URL(env.WEB_ORIGIN).port),
      strictPort: true,
      // Same-origin in the browser: Vite forwards /api to the Express API, so no CORS is needed.
      proxy: { "/api": `http://localhost:${env.API_PORT}` },
    },
  };
});
