import { defineConfig } from "vitest/config";

export const TEST_TIMEOUT = 20_000;

/** Config for running one package's tests from inside that package; Vitest only reads the config of its start directory. */
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: TEST_TIMEOUT,
  },
});
