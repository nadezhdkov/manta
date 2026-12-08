import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertManagedBranch, branchFor, createWorktree, isInside, removeWorktree, GitError } from "../src/index.ts";
import { makeRepo, sh, type Fixture } from "./helpers.ts";

let fx: Fixture;
beforeEach(() => {
  fx = makeRepo();
});
afterEach(() => fx.cleanup());

describe("branch names", () => {
  it("builds manta/<run>/<slug> and refuses anything that is not a plain slug", () => {
    expect(branchFor("run_01J", "fix")).toBe("manta/run_01J/fix");
    expect(() => branchFor("run_1", "../../main")).toThrow(/invalid branch slug/);
    expect(() => branchFor("run 1", "fix")).toThrow(/invalid run id/);
  });

  it("refuses to touch a branch outside manta/", () => {
    for (const b of ["main", "navarch/x", "manta/../main", "manta/a b", "manta/x~1"]) expect(() => assertManagedBranch(b)).toThrow(/refusing/);
    expect(() => assertManagedBranch("manta/run_1/fix")).not.toThrow();
  });
});

describe("isInside", () => {
  it("is true for the directory itself and its children, false for a sibling or a parent", () => {
    expect(isInside("/a/repo", "/a/repo")).toBe(true);
    expect(isInside("/a/repo", "/a/repo/x")).toBe(true);
    expect(isInside("/a/repo", "/a/repo-x")).toBe(false);
    expect(isInside("/a/repo", "/a")).toBe(false);
  });
});

describe("createWorktree", () => {
  it("creates a branch and a worktree at the start point's commit, outside the checkout", async () => {
    const base = sh(fx.repo, ["rev-parse", "HEAD"]);
    const path = join(fx.root, "wt-fix");
    const made = await createWorktree({ repo: fx.repo, path, branch: "manta/run_1/fix", startPoint: "main" });
    expect(made).toEqual({ path, branch: "manta/run_1/fix", base_commit: base });
    expect(readFileSync(join(path, "README.md"), "utf8")).toBe("hello\n");
    expect(sh(path, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("manta/run_1/fix");
  });

  it("refuses a worktree inside the repository, an existing path, a relative path and an unknown start point", async () => {
    await expect(createWorktree({ repo: fx.repo, path: join(fx.repo, "sub"), branch: "manta/a/b", startPoint: "main" })).rejects.toThrow(/inside the repository/);
    await expect(createWorktree({ repo: fx.repo, path: fx.root, branch: "manta/a/b", startPoint: "main" })).rejects.toThrow(/already exists/);
    await expect(createWorktree({ repo: fx.repo, path: "rel", branch: "manta/a/b", startPoint: "main" })).rejects.toThrow(/absolute/);
    await expect(createWorktree({ repo: fx.repo, path: join(fx.root, "x"), branch: "manta/a/b", startPoint: "nope" })).rejects.toThrow(/unknown start point/);
  });

  it("refuses a branch that already exists, without touching it", async () => {
    sh(fx.repo, ["branch", "manta/run_1/fix"]);
    const before = sh(fx.repo, ["rev-parse", "manta/run_1/fix"]);
    await expect(createWorktree({ repo: fx.repo, path: join(fx.root, "wt"), branch: "manta/run_1/fix", startPoint: "main" })).rejects.toThrow(/already exists/);
    expect(sh(fx.repo, ["rev-parse", "manta/run_1/fix"])).toBe(before);
  });

  it("refuses a non-managed branch before running git", async () => {
    await expect(createWorktree({ repo: fx.repo, path: join(fx.root, "wt"), branch: "main", startPoint: "main" })).rejects.toThrow(/refusing/);
  });

  it("refuses a directory that is not a git checkout", async () => {
    await expect(createWorktree({ repo: fx.root, path: join(fx.root, "wt"), branch: "manta/a/b", startPoint: "main" })).rejects.toThrow(GitError);
  });
});

describe("removeWorktree", () => {
  it("removes a clean merged worktree and its branch", async () => {
    const path = join(fx.root, "wt");
    await createWorktree({ repo: fx.repo, path, branch: "manta/run_1/fix", startPoint: "main" });
    const r = await removeWorktree({ repo: fx.repo, path });
    expect(r).toEqual({ removed: true, branch_deleted: true });
    expect(existsSync(path)).toBe(false);
    expect(sh(fx.repo, ["branch", "--list", "manta/run_1/fix"])).toBe("");
  });

  it("keeps a branch that has commits git does not consider merged, and says so", async () => {
    const path = join(fx.root, "wt");
    await createWorktree({ repo: fx.repo, path, branch: "manta/run_1/fix", startPoint: "main" });
    writeFileSync(join(path, "new.txt"), "work\n");
    sh(path, ["add", "new.txt"]);
    sh(path, ["commit", "-q", "-m", "work"]);
    const r = await removeWorktree({ repo: fx.repo, path });
    expect(r.branch_deleted).toBe(false);
    expect(sh(fx.repo, ["branch", "--list", "manta/run_1/fix"])).toContain("manta/run_1/fix");
  });

  it("refuses to remove a worktree with uncommitted changes unless forced", async () => {
    const path = join(fx.root, "wt");
    await createWorktree({ repo: fx.repo, path, branch: "manta/run_1/fix", startPoint: "main" });
    writeFileSync(join(path, "draft.txt"), "not yet saved\n");
    await expect(removeWorktree({ repo: fx.repo, path })).rejects.toThrow(/uncommitted changes/);
    expect(existsSync(join(path, "draft.txt"))).toBe(true);
    await removeWorktree({ repo: fx.repo, path, force: true });
    expect(existsSync(path)).toBe(false);
  });

  it("never removes the main checkout", async () => {
    await expect(removeWorktree({ repo: fx.repo, path: fx.repo, force: true })).rejects.toThrow(/main checkout/);
    expect(existsSync(join(fx.repo, "README.md"))).toBe(true);
  });

});
