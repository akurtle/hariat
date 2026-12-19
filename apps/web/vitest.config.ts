import { defineConfig } from "vitest/config";
import { SRC_DIR } from "./vite.config";

// Unit tests cover pure logic (config parsing, pins, labels, map padding), so
// they run in Node and need no .env or browser.
export default defineConfig({
  resolve: { alias: { "@": SRC_DIR } },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
