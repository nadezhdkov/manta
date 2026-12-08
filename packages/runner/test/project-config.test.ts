import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_CONFIG_BYTES, ProjectConfigError, commitExists, parseProjectConfig, readProjectConfig } from "../src/index.ts";
import { makeRepo, sh, type Fixture } from "./helpers.ts";

describe("parseProjectConfig", () => {
  it("gives the defaults for an empty file", () => {
    expect(parseProjectConfig("")).toEqual({ setup: [], verify: [], allowlist: [], protected_paths: [] });
  });

  it("reads every key", () => {
    const config = parseProjectConfig(
      [
        "autonomy_level: 2",
        "setup:",
        "  - pnpm install --frozen-lockfile",
        "verify:",
        "  - name: test",
        "    run: make test",
        "allowlist:",
        "  - make",
        "protected_paths:",
        "  - .github/",
        "",
      ].join("\n"),
    );
    expect(config.autonomy_level).toBe(2);
    expect(config.setup).toEqual(["pnpm install --frozen-lockfile"]);
    expect(config.verify).toEqual([{ name: "test", run: "make test", required: true }]);
    expect(config.allowlist).toEqual(["make"]);
    expect(config.protected_paths).toEqual([".github/"]);
  });

  it("treats a file with only comments as empty", () => {
    expect(parseProjectConfig("# nothing yet\n")).toEqual(parseProjectConfig(""));
  });

  it("accepts autonomy levels 0 to 3 and refuses the reserved 4 and negatives", () => {
    for (const level of [0, 1, 2, 3]) expect(parseProjectConfig(`autonomy_level: ${level}`).autonomy_level).toBe(level);
    expect(() => parseProjectConfig("autonomy_level: 4")).toThrow(ProjectConfigError);
    expect(() => parseProjectConfig("autonomy_level: -1")).toThrow(ProjectConfigError);
    expect(() => parseProjectConfig("autonomy_level: 1.5")).toThrow(ProjectConfigError);
  });

  it("refuses unknown keys, so a typo cannot silently disable a check", () => {
    expect(() => parseProjectConfig("verfiy: []")).toThrow(/verfiy/);
  });

  it("refuses an unknown key inside a verify check", () => {
    expect(() => parseProjectConfig("verify:\n  - name: test\n    run: make test\n    requried: false\n")).toThrow(ProjectConfigError);
  });

  it("defaults a verify check to required and lets it be optional", () => {
    const config = parseProjectConfig("verify:\n  - name: lint\n    run: make lint\n    required: false\n");
    expect(config.verify[0]?.required).toBe(false);
  });

  it("refuses an empty verify command or name", () => {
    expect(() => parseProjectConfig("verify:\n  - name: ''\n    run: make\n")).toThrow(ProjectConfigError);
    expect(() => parseProjectConfig("verify:\n  - name: test\n    run: ''\n")).toThrow(ProjectConfigError);
  });

  it("names the first problem and where it is", () => {
    expect(() => parseProjectConfig("setup:\n  - ok\n  - ''\n")).toThrow(/^\.manta\/project\.yaml: setup\.1:/);
  });

  it("refuses invalid YAML", () => {
    expect(() => parseProjectConfig("setup: [unclosed")).toThrow(/not valid YAML/);
  });

  it("refuses duplicate keys", () => {
    expect(() => parseProjectConfig("autonomy_level: 1\nautonomy_level: 3\n")).toThrow(ProjectConfigError);
  });

  it("refuses a file larger than the limit before parsing it", () => {
    const huge = "setup:\n  - " + "x".repeat(MAX_CONFIG_BYTES) + "\n";
    expect(() => parseProjectConfig(huge)).toThrow(/larger than/);
  });

  it("refuses a YAML alias bomb", () => {
    const bomb = [
      "a: &a [x, x, x, x, x, x, x, x, x, x]",
      "b: &b [*a, *a, *a, *a, *a, *a, *a, *a, *a, *a]",
      "c: &c [*b, *b, *b, *b, *b, *b, *b, *b, *b, *b]",
      "d: &d [*c, *c, *c, *c, *c, *c, *c, *c, *c, *c]",
      "e: &e [*d, *d, *d, *d, *d, *d, *d, *d, *d, *d]",
      "f: &f [*e, *e, *e, *e, *e, *e, *e, *e, *e, *e]",
      "",
    ].join("\n");
    expect(() => parseProjectConfig(bomb)).toThrow(ProjectConfigError);
  });
});

describe("readProjectConfig and commitExists", () => {
  let fx: Fixture;
  let commit: string;

  beforeEach(() => {
    fx = makeRepo();
    mkdirSync(join(fx.repo, ".manta"));
    writeFileSync(join(fx.repo, ".manta", "project.yaml"), "autonomy_level: 1\nallowlist:\n  - make\n");
    sh(fx.repo, ["add", "-A"]);
    sh(fx.repo, ["commit", "-q", "-m", "config"]);
    commit = sh(fx.repo, ["rev-parse", "HEAD"]);
  });
  afterEach(() => fx.cleanup());

  it("reads the file as it is at the given commit", async () => {
    const config = await readProjectConfig(fx.repo, commit);
    expect(config.autonomy_level).toBe(1);
    expect(config.allowlist).toEqual(["make"]);
  });

  it("ignores an uncommitted change in the working tree", async () => {
    writeFileSync(join(fx.repo, ".manta", "project.yaml"), "autonomy_level: 3\n");
    expect((await readProjectConfig(fx.repo, commit)).autonomy_level).toBe(1);
  });

  it("gives the defaults when the commit has no .manta/project.yaml", async () => {
    sh(fx.repo, ["rm", "-q", "-r", ".manta"]);
    sh(fx.repo, ["commit", "-q", "-m", "drop config"]);
    const bare = sh(fx.repo, ["rev-parse", "HEAD"]);
    expect(await readProjectConfig(fx.repo, bare)).toEqual(parseProjectConfig(""));
  });

  it("reports whether a commit exists", async () => {
    expect(await commitExists(fx.repo, commit)).toBe(true);
    expect(await commitExists(fx.repo, "0".repeat(40))).toBe(false);
  });
});
