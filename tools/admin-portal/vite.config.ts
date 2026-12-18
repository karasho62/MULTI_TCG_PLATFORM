import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_PORT = process.env.STUDIO_PORT || "4173";

export default defineConfig({
  base: process.env.VITE_BASE_PATH || "./",
  root: path.join(ROOT, "web"),
  plugins: [react()],
  build: {
    outDir: path.join(ROOT, "dist", "web"),
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (
            id.includes("node_modules/react/") ||
            id.includes("node_modules/react-dom/") ||
            id.includes("node_modules/scheduler/")
          ) {
            return "react-vendor";
          }
          if (
            id.includes("packages/platform-kernel") ||
            id.includes("@tcg/platform-kernel")
          ) {
            return "kernel";
          }
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: `http://127.0.0.1:${STUDIO_PORT}`,
        changeOrigin: true,
      },
    },
  },
});
