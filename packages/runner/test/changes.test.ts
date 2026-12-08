import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { changedFiles } from "../src/index.ts";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } }).trim();

describe("changedFiles", () => {
  it("lists modified, deleted, staged, committed and untracked files, not ignored ones", async () => {
    const dir = mkdtempSync(join(tmpdir(), "manta-changes-"));
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.email", "t@example.com");
    git(dir, "config", "user.name", "t");
    mkdirSync(join(dir, "src"));
    for (const f of ["src/keep.ts", "src/edit.ts", "src/gone.ts", "src/old.ts"]) writeFileSync(join(dir, f), "x\n");
    writeFileSync(join(dir, ".gitignore"), "*.log\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "init");
    const base = git(dir, "rev-parse", "HEAD");
    expect(await changedFiles(dir, base)).toEqual([]);

    writeFileSync(join(dir, "src/edit.ts"), "changed\n");
    rmSync(join(dir, "src/gone.ts"));
    git(dir, "mv", "src/old.ts", "src/new.ts");
    writeFileSync(join(dir, "src/committed.ts"), "c\n");
    git(dir, "add", "src/committed.ts");
    git(dir, "commit", "-q", "-m", "more");
    writeFileSync(join(dir, "with space.txt"), "s\n");
    writeFileSync(join(dir, "debug.log"), "ignored\n");

    expect(await changedFiles(dir, base)).toEqual(["src/committed.ts", "src/edit.ts", "src/gone.ts", "src/new.ts", "src/old.ts", "with space.txt"]);
  });
});
