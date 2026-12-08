import vue from "@vitejs/plugin-vue";
import { mergeConfig } from "vitest/config";
import base from "../../test/package-vitest.ts";

// The shared package config keeps the no-real-agents stubs on PATH. Pure logic runs in Node; a component test opts into
// the DOM with `// @vitest-environment happy-dom`.
export default mergeConfig(base, { plugins: [vue()] });
