import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

const ROOT = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.join(ROOT, "web", "src"),
    },
  },
  test: {
    environment: "happy-dom",
    globals: false,
    testTimeout: 15_000,
    setupFiles: [path.join(ROOT, "web", "src", "__tests__", "setup.ts")],
    include: ["web/src/__tests__/**/*.test.{ts,tsx}"],
    restoreMocks: true,
    clearMocks: true,
    css: false,
  },
});
