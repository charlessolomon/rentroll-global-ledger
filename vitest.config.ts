import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Frontend unit tests.
 *
 * Deliberately separate from the Vite app config: this loads no React plugin
 * and no Tailwind, because what is worth testing here is pure logic — money
 * formatting, permission checks, and the rent timeline's geometry. Rendering
 * tests would need jsdom and would mostly assert that shadcn renders, which it
 * does.
 *
 * The `@` alias is declared explicitly rather than via vite-tsconfig-paths.
 * That plugin walks the project's tsconfig graph on startup and exhausts the
 * heap here (`Fatal process out of memory: Zone`) before a single test runs.
 * One alias is all this config needs.
 *
 * The server has its own suite (server/vitest.config.ts) that runs against a
 * real database.
 */
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    environment: "node",
  },
});
