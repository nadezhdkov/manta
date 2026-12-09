import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MAX_LINES_PER_FILE, parseUnifiedDiff, workspaceDiff } from "../src/index.ts";
import { makeRepo, sh } from "./helpers.ts";

describe("parseUnifiedDiff", () => {
  const text = [
    "diff --git a/a.txt b/a.txt",
    "index 111..222 100644",
    "--- a/a.txt",
    "+++ b/a.txt",
    "@@ -1,3 +1,4 @@ intro",
    " one",
    "-two",
    "+TWO",
    "+two and a half",
    " three",
    "\\ No newline at end of file",
    "@@ -10,2 +11,2 @@",
    " ten",
    "-eleven",
    "+ELEVEN",
    "diff --git a/new file.txt b/new file.txt",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/new file.txt",
    "@@ -0,0 +1 @@",
    "+hi",
    "diff --git a/gone.txt b/gone.txt",
    "deleted file mode 100644",
    "--- a/gone.txt",
    "+++ /dev/null",
    "@@ -1 +0,0 @@",
    "-bye",
    "diff --git a/img.png b/img.png",
    "Binary files a/img.png and b/img.png differ",
    "",
  ].join("\n");

  it("numbers lines on both sides, counts changes and tells added, deleted and binary files apart", () => {
    const [a, added, gone, img] = parseUnifiedDiff(text);
    expect(a).toMatchObject({ path: "a.txt", status: "modified", additions: 3, deletions: 2, binary: false });
    expect(a!.hunks).toHaveLength(2);
    expect(a!.hunks[0]!.lines).toEqual([
      { kind: "context", old: 1, new: 1, text: "one" },
      { kind: "del", old: 2, new: null, text: "two" },
      { kind: "add", old: null, new: 2, text: "TWO" },
      { kind: "add", old: null, new: 3, text: "two and a half" },
      { kind: "context", old: 3, new: 4, text: "three" },
    ]);
    expect(a!.hunks[1]!.lines[0]).toMatchObject({ old: 10, new: 11 });
    expect(added).toMatchObject({ path: "new file.txt", status: "added", additions: 1 });
    expect(gone).toMatchObject({ path: "gone.txt", status: "deleted", deletions: 1 });
    expect(img).toMatchObject({ path: "img.png", binary: true, hunks: [] });
  });

  it("cuts a very long file and says so, still counting every change", () => {
    const body = Array.from({ length: MAX_LINES_PER_FILE + 50 }, (_, i) => `+line ${i}`);
    const [f] = parseUnifiedDiff(["diff --git a/big.txt b/big.txt", "new file mode 100644", "--- /dev/null", "+++ b/big.txt", `@@ -0,0 +1,${body.length} @@`, ...body, ""].join("\n"));
    expect(f!.truncated).toBe(true);
    expect(f!.hunks[0]!.lines).toHaveLength(MAX_LINES_PER_FILE);
    expect(f!.additions).toBe(MAX_LINES_PER_FILE + 50);
  });
});

describe("workspaceDiff", () => {
  it("covers committed, edited, deleted and untracked files, text and binary", async () => {
    const fx = makeRepo({ "keep.txt": "keep\n", "edit.txt": "a\nb\nc\n", "gone.txt": "bye\n" });
    try {
      const base = sh(fx.repo, ["rev-parse", "HEAD"]);
      writeFileSync(join(fx.repo, "edit.txt"), "a\nB\nc\n");
      rmSync(join(fx.repo, "gone.txt"));
      writeFileSync(join(fx.repo, "committed.txt"), "c1\n");
      sh(fx.repo, ["add", "committed.txt"]);
      sh(fx.repo, ["commit", "-q", "-m", "more"]);
      writeFileSync(join(fx.repo, "with space.txt"), "x\ny\n");
      writeFileSync(join(fx.repo, "blob.bin"), Buffer.from([1, 2, 0, 3]));
      const d = await workspaceDiff(fx.repo, base);
      expect(d.base).toBe(base);
      expect(d.files.map((f) => f.path)).toEqual(["blob.bin", "committed.txt", "edit.txt", "gone.txt", "with space.txt"]);
      const by = Object.fromEntries(d.files.map((f) => [f.path, f]));
      expect(by["edit.txt"]).toMatchObject({ status: "modified", additions: 1, deletions: 1 });
      expect(by["gone.txt"]).toMatchObject({ status: "deleted", deletions: 1 });
      expect(by["committed.txt"]).toMatchObject({ status: "added", additions: 1 });
      expect(by["with space.txt"]).toMatchObject({ status: "added", additions: 2 });
      expect(by["with space.txt"]!.hunks[0]!.lines.map((l) => l.text)).toEqual(["x", "y"]);
      expect(by["blob.bin"]).toMatchObject({ binary: true, hunks: [] });
    } finally {
      fx.cleanup();
    }
  });

  it("is empty when nothing changed", async () => {
    const fx = makeRepo();
    try {
      expect(await workspaceDiff(fx.repo, sh(fx.repo, ["rev-parse", "HEAD"]))).toMatchObject({ files: [], omitted: 0 });
    } finally {
      fx.cleanup();
    }
  });
});
