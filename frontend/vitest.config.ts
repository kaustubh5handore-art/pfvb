import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  // Components use Next's automatic JSX runtime at build time; vitest's
  // esbuild transform must match it or rendered-component tests fail with
  // "React is not defined".
  esbuild: { jsx: "automatic" },
  test: {
    environment: "jsdom",
    include: ["tests/**/*.test.{ts,tsx}"],
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./"),
    },
  },
});
