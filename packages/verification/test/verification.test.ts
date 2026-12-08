// Ported from Navarch (packages/verification/test/verification.test.ts, MIT, same owner), without the container tests,
// and with checks written as programs (no shell). New tests: redaction, timeouts, programs that cannot start, and the
// time the path matcher takes on adversarial input.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { minimalEnv } from "@manta/runner";
import { describe, expect, it } from "vitest";
import { matchesPath, verify } from "../src/index.ts";

function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "manta-verify-"));
  writeFileSync(join(dir, "ok.txt"), "ok\n");
  return dir;
}

const node = (script: string) => `${process.execPath} -e ${script}`;
const base = { env: minimalEnv(), timeoutMs: 10_000, onOutput: () => {} };

describe("verify", () => {
  it("runs each check in the workspace and passes when all succeed", async () => {
    const report = await verify({
      ...base,
      cwd: workspace(),
      checks: [
        { name: "exists", run: node("require('fs').statSync('ok.txt')"), required: true },
        { name: "echo", run: node("console.log('hello')"), required: true },
      ],
      changedFiles: ["src/a.ts"],
      protectedPaths: [],
    });
    expect(report.passed).toBe(true);
    expect(report.blocking_failures).toEqual([]);
    expect(report.warnings).toEqual([]);
    expect(report.checks.map((c) => [c.name, c.exit_code])).toEqual([
      ["exists", 0],
      ["echo", 0],
    ]);
    expect(report.checks[1]?.output_tail).toBe("hello");
  });

  it("blocks on a failing required check and only warns on an optional one", async () => {
    const report = await verify({
      ...base,
      cwd: workspace(),
      checks: [
        { name: "lint", run: node("console.error('E501'),process.exit(1)"), required: false },
        { name: "test", run: node("console.log('1failed'),process.exit(2)"), required: true },
        { name: "after", run: node("0"), required: true },
      ],
      changedFiles: [],
      protectedPaths: [],
    });
    expect(report.passed).toBe(false);
    expect(report.blocking_failures).toEqual([`test: \`${node("console.log('1failed'),process.exit(2)")}\` exited with 2: 1failed`]);
    expect(report.warnings).toEqual([`lint (optional): \`${node("console.error('E501'),process.exit(1)")}\` exited with 1: E501`]);
    // Later checks still run, so the report shows everything that is wrong at once.
    expect(report.checks.map((c) => c.name)).toEqual(["lint", "test", "after"]);
  });

  it("warns that a run without checks is unverified", async () => {
    const report = await verify({ ...base, cwd: workspace(), checks: [], changedFiles: ["a"], protectedPaths: [] });
    expect(report).toMatchObject({ passed: true, blocking_failures: [] });
    expect(report.warnings).toEqual(["unverified: the project defines no verify commands (.manta/project.yaml)"]);
  });

  it("warns about changed files under protected paths", async () => {
    const report = await verify({
      ...base,
      cwd: workspace(),
      checks: [{ name: "ok", run: node("0"), required: true }],
      changedFiles: ["src/a.ts", ".github/workflows/ci.yml", "web/package.json", "config/.env.local"],
      protectedPaths: [".github/workflows/**", "package.json", "**/*.env*"],
    });
    expect(report.passed).toBe(true);
    expect(report.warnings).toEqual([
      "protected path changed: .github/workflows/ci.yml",
      "protected path changed: web/package.json",
      "protected path changed: config/.env.local",
    ]);
  });

  it("stops at once when aborted and reports the check as killed", async () => {
    const abort = new AbortController();
    const started = Date.now();
    const pending = verify({
      ...base,
      cwd: workspace(),
      checks: [
        { name: "slow", run: node("setInterval(()=>{},1000)"), required: true },
        { name: "never", run: node("0"), required: true },
      ],
      changedFiles: [],
      protectedPaths: [],
      signal: abort.signal,
    });
    setTimeout(() => abort.abort(), 150);
    const report = await pending;
    expect(Date.now() - started).toBeLessThan(8_000);
    expect(report.passed).toBe(false);
    expect(report.checks.map((c) => [c.name, c.exit_code])).toEqual([["slow", null]]);
  });

  it("does not start when it is already aborted, and says it was cancelled", async () => {
    const abort = new AbortController();
    abort.abort();
    const report = await verify({ ...base, cwd: workspace(), checks: [{ name: "a", run: node("0"), required: true }], changedFiles: [], protectedPaths: [], signal: abort.signal });
    expect(report).toMatchObject({ passed: false, checks: [], blocking_failures: ["verification was cancelled"] });
  });

  it("kills a check that runs too long and blocks, saying it timed out", async () => {
    const report = await verify({ ...base, timeoutMs: 400, cwd: workspace(), checks: [{ name: "hang", run: node("setInterval(()=>{},1000)"), required: true }], changedFiles: [], protectedPaths: [] });
    expect(report.passed).toBe(false);
    expect(report.checks[0]?.exit_code).toBeNull();
    expect(report.blocking_failures[0]).toMatch(/^hang: .* timed out after 0s and was killed/);
  });

  it("blocks, rather than throws, when a check's program does not exist or the command is empty", async () => {
    const report = await verify({
      ...base,
      cwd: workspace(),
      checks: [
        { name: "missing", run: "manta-no-such-program --flag", required: true },
        { name: "empty", run: "  ", required: false },
      ],
      changedFiles: [],
      protectedPaths: [],
    });
    expect(report.passed).toBe(false);
    expect(report.blocking_failures[0]).toMatch(/^missing: .* could not be started/);
    expect(report.warnings[0]).toMatch(/^empty \(optional\): .* could not be started \(empty command\)/);
    expect(report.checks.map((c) => c.exit_code)).toEqual([null, null]);
  });

  it("does not use a shell: operators are plain arguments", async () => {
    const dir = workspace();
    const report = await verify({
      ...base,
      cwd: dir,
      checks: [{ name: "args", run: `${process.execPath} -e console.log(process.argv.slice(1).join('|')) && touch pwned ; id`, required: true }],
      changedFiles: [],
      protectedPaths: [],
    });
    expect(report.passed).toBe(true);
    expect(report.checks[0]?.output_tail).toBe("&&|touch|pwned|;|id");
  });

  it("redacts secrets in the report and in the output it streams, line by line", async () => {
    const token = `ghp_${"a1B2c3D4e5".repeat(3)}`;
    const streamed: string[] = [];
    const dir = workspace();
    // The token arrives in two writes, so only whole-line redaction can see it.
    writeFileSync(join(dir, "leak.js"), `process.stdout.write("token ${token.slice(0, 12)}");setTimeout(()=>{process.stdout.write("${token.slice(12)}\\n");process.exit(1)},60)`);
    const report = await verify({
      ...base,
      onOutput: (chunk) => streamed.push(chunk),
      cwd: dir,
      checks: [{ name: "leaky", run: `${process.execPath} leak.js`, required: true }],
      changedFiles: [],
      protectedPaths: [],
    });
    expect(report.checks[0]?.exit_code).toBe(1);
    expect(JSON.stringify(report)).not.toContain("a1B2c3D4e5");
    expect(report.checks[0]?.output_tail).toBe("token [REDACTED]");
    expect(streamed.join("")).not.toContain("a1B2c3D4e5");
    expect(streamed.join("")).toContain("token [REDACTED]\n");
    expect(streamed[0]).toMatch(/^--- verify: leaky: /);
  });

  it("gives the checks the environment it is passed, not the daemon's", async () => {
    process.env.MANTA_TEST_LEAK = "secret-value";
    try {
      const report = await verify({
        ...base,
        cwd: workspace(),
        checks: [{ name: "env", run: node("process.exit(process.env.MANTA_TEST_LEAK===undefined?0:1)"), required: true }],
        changedFiles: [],
        protectedPaths: [],
      });
      expect(report.passed).toBe(true);
    } finally {
      delete process.env.MANTA_TEST_LEAK;
    }
  });

  it("keeps a short, single-line tail of a noisy check", async () => {
    const report = await verify({ ...base, cwd: workspace(), checks: [{ name: "noisy", run: node("console.log('line\\n'.repeat(500)+'END');process.exit(1)"), required: true }], changedFiles: [], protectedPaths: [] });
    const tail = report.checks[0]!.output_tail;
    expect(tail.length).toBeLessThanOrEqual(504);
    expect(tail.endsWith("END")).toBe(true);
    expect(tail).not.toContain("\n");
  });
});

describe("matchesPath", () => {
  it("matches gitignore-like globs", () => {
    expect(matchesPath(".github/workflows/**", ".github/workflows/a/b.yml")).toBe(true);
    expect(matchesPath(".github/workflows/**", ".github/other.yml")).toBe(false);
    expect(matchesPath("package.json", "package.json")).toBe(true);
    expect(matchesPath("package.json", "apps/web/package.json")).toBe(true);
    expect(matchesPath("package.json", "package.json.bak")).toBe(false);
    expect(matchesPath("**/*.env*", ".env")).toBe(true);
    expect(matchesPath("**/*.env*", "a/b/prod.env.local")).toBe(true);
    expect(matchesPath("src/*.ts", "src/a/b.ts")).toBe(false);
  });

  it("matches ? and * within a segment only, and anchors a pattern with a slash at the root", () => {
    expect(matchesPath("src/?.ts", "src/a.ts")).toBe(true);
    expect(matchesPath("src/?.ts", "src/ab.ts")).toBe(false);
    expect(matchesPath("a*c", "abbbc")).toBe(true);
    expect(matchesPath("a*c", "a/c")).toBe(false);
    expect(matchesPath("src/*.ts", "x/src/a.ts")).toBe(false);
    expect(matchesPath("/src/*.ts", "src/a.ts")).toBe(true);
    expect(matchesPath("docs/**/index.md", "docs/index.md")).toBe(true);
    expect(matchesPath("docs/**/index.md", "docs/a/b/index.md")).toBe(true);
    expect(matchesPath("docs/**/index.md", "docs/a/b/other.md")).toBe(false);
    expect(matchesPath("a.b", "axb")).toBe(false);
    expect(matchesPath("(x)+[y]", "(x)+[y]")).toBe(true);
  });

  it("takes time proportional to the sizes, however many ** a pattern has", () => {
    const started = performance.now();
    expect(matchesPath("**/**/**/**/**/**/**/**/x", `${"a/".repeat(4000)}y`)).toBe(false);
    expect(matchesPath("*a*a*a*a*a*a*a*b", "a".repeat(20_000))).toBe(false);
    expect(matchesPath("**/*a*a*a*a*b", `${"a".repeat(500)}/`.repeat(40))).toBe(false);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
