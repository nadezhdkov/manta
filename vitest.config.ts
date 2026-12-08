import { defineConfig } from "vitest/config";
import { TEST_TIMEOUT } from "./test/package-vitest.ts";

export default defineConfig({
  test: {
    testTimeout: TEST_TIMEOUT,
    setupFiles: ["./test/no-real-agents.ts"],
    include: ["apps/*/test/**/*.test.ts", "packages/*/test/**/*.test.ts"],
    exclude: ["**/node_modules/**", "apps/web/**"],
  },
});
