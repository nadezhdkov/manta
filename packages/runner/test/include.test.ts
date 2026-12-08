import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { copyIncluded, createWorktree, parseWorktreeInclude } from "../src/index.ts";
import { makeRepo, sh, type Fixture } from "./helpers.ts";

describe("parseWorktreeInclude", () => {
  it("drops blank lines and comments and trims the rest", () => {
    expect(parseWorktreeInclude("# secrets\n  .env  \n\nlocal/\n# end\n")).toEqual([".env", "local/"]);
  });
});

describe("copyIncluded", () => {
  let fx: Fixture;
  let wt: string;

  beforeEach(async () => {
    fx = makeRepo({ ".worktreeinclude": ".env\nlocal/\n*.pem\n../outside\n.git/config\nmissing.txt\ntracked.txt\nREADME.md\n" });
    writeFileSync(join(fx.repo, "tracked.txt"), "tracked\n");
    sh(fx.repo, ["add", "tracked.txt"]);
    sh(fx.repo, ["commit", "-q", "-m", "track"]);
    writeFileSync(join(fx.repo, ".env"), "TOKEN=local-only\n");
    mkdirSync(join(fx.repo, "local", "cache"), { recursive: true });
    writeFileSync(join(fx.repo, "local", "cache", "x.bin"), "cache\n");
    wt = join(fx.root, "wt");
    await createWorktree({ repo: fx.repo, path: wt, branch: "manta/run_1/fix", startPoint: "main" });
  });
  afterEach(() => fx.cleanup());

  it("copies the gitignored files it lists, and skips with a reason what it must not copy", async () => {
    const report = await copyIncluded({ repo: fx.repo, worktree: wt, baseCommit: sh(fx.repo, ["rev-parse", "main"]) });
    expect(report.copied.sort()).toEqual([".env", "local/"]);
    expect(readFileSync(join(wt, ".env"), "utf8")).toBe("TOKEN=local-only\n");
    expect(existsSync(join(wt, "local", "cache", "x.bin"))).toBe(true);

    const reason = (p: string) => report.skipped.find((s) => s.path === p)?.reason;
    expect(reason("*.pem")).toMatch(/globs/);
    expect(reason("../outside")).toMatch(/inside the repository/);
    expect(reason(".git/config")).toMatch(/git's own/);
    expect(reason("missing.txt")).toMatch(/does not exist/);
    expect(reason("tracked.txt")).toMatch(/is not gitignored/);
    expect(report.copied).not.toContain("tracked.txt");
    expect(reason("README.md")).toMatch(/is not gitignored|tracked|already exists/);
  });

  it("never overwrites a committed file with an ignored copy", async () => {
    writeFileSync(join(fx.repo, ".gitignore"), ".env\nlocal/\nREADME.md\n");
    writeFileSync(join(fx.repo, "README.md"), "local edit\n");
    sh(fx.repo, ["add", ".gitignore"]);
    sh(fx.repo, ["commit", "-q", "-m", "ignore readme"]);
    const report = await copyIncluded({ repo: fx.repo, worktree: wt, baseCommit: sh(fx.repo, ["rev-parse", "main"]) });
    expect(report.copied).not.toContain("README.md");
    expect(readFileSync(join(wt, "README.md"), "utf8")).toBe("hello\n");
  });

  it("does not copy a committed file, even one missing from the worktree, because git does not report it as ignored", async () => {
    writeFileSync(join(fx.repo, ".gitignore"), ".env\nlocal/\nREADME.md\n");
    writeFileSync(join(fx.repo, "README.md"), "local edit\n");
    sh(fx.repo, ["add", ".gitignore"]);
    sh(fx.repo, ["commit", "-q", "-m", "ignore readme"]);
    rmSync(join(wt, "README.md"));
    const report = await copyIncluded({ repo: fx.repo, worktree: wt, baseCommit: sh(fx.repo, ["rev-parse", "main"]) });
    expect(report.copied).not.toContain("README.md");
    expect(report.skipped.find((s) => s.path === "README.md")?.reason).toMatch(/is not gitignored/);
    expect(existsSync(join(wt, "README.md"))).toBe(false);
  });

  it("does nothing when the repository has no include list", async () => {
    const empty = makeRepo();
    try {
      const w = join(empty.root, "wt");
      await createWorktree({ repo: empty.repo, path: w, branch: "manta/a/b", startPoint: "main" });
      expect(await copyIncluded({ repo: empty.repo, worktree: w, baseCommit: sh(empty.repo, ["rev-parse", "main"]) })).toEqual({ copied: [], skipped: [] });
    } finally {
      empty.cleanup();
    }
  });
});
