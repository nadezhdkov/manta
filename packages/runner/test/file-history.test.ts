import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fileCommitPatch, fileHistory } from "../src/files.ts";

let dir: string;
const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@x", "-c", "commit.gpgsign=false", ...a], { cwd: dir, encoding: "utf8" });
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "manta-hist-"));
  g("init", "-q");
  writeFileSync(join(dir, "a.ts"), "one\n");
  g("add", "."), g("commit", "-q", "-m", "first: add a");
  writeFileSync(join(dir, "a.ts"), "one\ntwo\n");
  g("commit", "-q", "-am", "second; two --force");
  writeFileSync(join(dir, ".env"), "TOKEN=x\n");
  g("add", "."), g("commit", "-q", "-m", "env");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const code = async (fn: () => Promise<unknown>) => fn().then(() => undefined, (e: { code?: string }) => e.code);

describe("file history", () => {
  it("lists the commits that touched a file, newest first, subjects as plain text", async () => {
    const h = await fileHistory(dir, "a.ts");
    expect(h.commits.map((c) => c.subject)).toEqual(["second; two --force", "first: add a"]);
    expect(h.commits[0]!.short).toHaveLength(8);
    expect(h.truncated).toBe(false);
  });

  it("is empty for a file git does not know, and refuses a bad path", async () => {
    expect((await fileHistory(dir, "nope.ts")).commits).toEqual([]);
    expect(await code(() => fileHistory(dir, "../x"))).toBe("bad_path");
    expect(await code(() => fileHistory(dir, ".git/config"))).toBe("bad_path");
  });

  it("shows what one commit did to the file, and takes only a commit id", async () => {
    const [latest] = (await fileHistory(dir, "a.ts")).commits;
    const p = await fileCommitPatch(dir, "a.ts", latest!.hash);
    expect(p.patch).toContain("+two");
    expect(await code(() => fileCommitPatch(dir, "a.ts", "--output=/tmp/x"))).toBe("bad_query");
    expect(await code(() => fileCommitPatch(dir, "a.ts", "HEAD"))).toBe("bad_query");
    expect(await code(() => fileCommitPatch(dir, "a.ts", "deadbeefdeadbeef"))).toBe("not_found");
  });

  it("hides a secret file's history from a phone", async () => {
    expect(await code(() => fileHistory(dir, ".env", { phone: true }))).toBe("hidden_file");
    expect((await fileHistory(dir, ".env")).commits).toHaveLength(1);
  });
});
