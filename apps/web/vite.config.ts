import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv } from "vite";

// One .env for the whole repo, at the root. VITE_* variables reach the browser.
const ENV_DIR = fileURLToPath(new URL("../..", import.meta.url));
export const SRC_DIR = fileURLToPath(new URL("./src", import.meta.url));

/**
 * What the built page may load: itself, the map's style and tiles, and the font. Sent by
 * `vite preview`; put the same header on whatever serves the build. Not on the dev server,
 * whose hot reload needs inline scripts.
 */
export function pagePolicy(mapStyleUrl: string): string {
  const map = new URL(mapStyleUrl).origin;
  return Object.entries({
    "default-src": ["'self'"],
    "script-src": ["'self'"],
    // MapLibre draws in a worker it makes from a blob.
    "worker-src": ["'self'", "blob:"],
    "connect-src": ["'self'", map],
    "img-src": ["'self'", "data:", "blob:", map],
    "style-src": ["'self'", "https://fonts.googleapis.com"],
    "font-src": ["https://fonts.gstatic.com"],
    "object-src": ["'none'"],
    "base-uri": ["'none'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  })
    .map(([name, sources]) => `${name} ${sources.join(" ")}`)
    .join("; ");
}

const PAGE_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  // The device features the app uses: location, and the microphone for push-to-talk.
  "Permissions-Policy": "geolocation=(self), camera=(), microphone=(self), payment=()",
};

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ENV_DIR, "");
  if (!env.API_PORT) throw new Error("API_PORT is not set (see .env.example)");
  if (!env.WEB_ORIGIN) throw new Error("WEB_ORIGIN is not set (see .env.example)");

  const port = Number(new URL(env.WEB_ORIGIN).port);
  const styleUrl = env.VITE_MAP_STYLE_URL || "https://tiles.openfreemap.org/styles/positron";

  return {
    envDir: ENV_DIR,
    plugins: [react()],
    resolve: { alias: { "@": SRC_DIR } },
    server: {
      port,
      strictPort: true,
      headers: PAGE_HEADERS,
      // Same-origin in the browser: Vite forwards /api to the Express API, so no CORS is needed.
      proxy: { "/api": `http://localhost:${env.API_PORT}` },
    },
    // The built app, on the same address: the API takes writes from WEB_ORIGIN only.
    preview: {
      port,
      strictPort: true,
      headers: { ...PAGE_HEADERS, "Content-Security-Policy": pagePolicy(styleUrl) },
    },
  };
});
