import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

// Renderer-only build. Main/preload compile via tsc (tsconfig.node.json).
export default defineConfig({
  root: "src/renderer",
  base: "./",
  plugins: [react()],
  build: {
    outDir: path.resolve(__dirname, "dist-renderer"),
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules")) {
            if (
              id.includes("/react/") ||
              id.includes("/react-dom/") ||
              id.includes("/scheduler/") ||
              id.includes("/zustand/")
            ) {
              return "vendor-react";
            }
            if (id.includes("/highlight.js/")) return "vendor-hljs";
            if (id.includes("/marked/") || id.includes("/dompurify/")) return "vendor-markdown";
            if (id.includes("/lucide-react/")) return "vendor-icons";
            if (id.includes("/yaml/")) return "vendor-yaml";
          }
          if (
            id.includes("/src/renderer/i18n-") ||
            id.includes("/src/renderer/i18n-groups/")
          ) {
            return "i18n-dicts";
          }
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5183,
    strictPort: true,
  },
  test: {
    root: path.resolve(__dirname),
    environment: "node",
    include: ["tests/**/*.test.{ts,tsx}"],
    setupFiles: ["tests/setup.ts"],
  },
} as import("vitest/config").ViteUserConfig);
