import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // The RLS suite talks to a real database. Running files in parallel would
    // contend for pooler connections and make failures look flaky rather than
    // real, which is the fastest way to get a security suite ignored.
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
    include: ["src/**/*.test.ts"],
  },
});
