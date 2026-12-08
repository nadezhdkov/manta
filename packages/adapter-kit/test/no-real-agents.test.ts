// Adapted from Navarch (packages/adapters/kit/test/no-real-agents.test.ts, MIT, same owner).
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../../", import.meta.url));

describe("tests never reach a real agent CLI", () => {
  it("runs with the agent CLIs stubbed out on PATH", () => {
    for (const cli of ["claude", "codex"]) {
      const run = spawnSync(cli, ["--version"], { encoding: "utf8" });
      expect(run.status, cli).toBe(127);
      expect(run.stderr).toContain(`test tried to run the real ${cli} CLI`);
    }
  });

  it("never lets a test see a provider key or a keychain", () => {
    expect(process.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(process.env.OPENAI_API_KEY).toBeUndefined();
    expect(spawnSync("secret-tool", ["lookup", "a", "b"], { encoding: "utf8" }).status).toBe(127);
  });

  it("gives every package with tests a vitest config that keeps the stubs", () => {
    const dirs = ["apps", "packages"]
      .filter((top) => existsSync(join(root, top)))
      .flatMap((top) => readdirSync(join(root, top)).map((d) => `${top}/${d}`))
      .filter((d) => existsSync(join(root, d, "test")));
    expect(dirs).toContain("packages/adapter-kit");
    for (const d of dirs) {
      const config = join(root, d, "vitest.config.ts");
      expect(existsSync(config), `${d} has no vitest.config.ts`).toBe(true);
      expect(readFileSync(config, "utf8"), d).toContain("test/package-vitest.ts");
    }
  });
});
