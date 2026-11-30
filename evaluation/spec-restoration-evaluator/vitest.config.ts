import { defineConfig } from "vitest/config";

// The evaluator is not a workspace member, so the root vitest.config.ts (packages/*/test) does not pick it up.
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    maxWorkers: 4,
  },
});
