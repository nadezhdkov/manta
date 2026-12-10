import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_HITS, createEntry, deleteEntry, listPaths, renameEntry, searchText } from "../src/files.ts";

let dir: string;
let outside: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "manta-ops-"));
  outside = mkdtempSync(join(tmpdir(), "manta-ops-out-"));
  execFileSync("git", ["init", "-q", dir]);
  mkdirSync(join(dir, "src", "ui"), { recursive: true });
  writeFileSync(join(dir, "src", "a.ts"), "export const Alpha = 1;\nconst beta = 2;\n");
  writeFileSync(join(dir, "src", "ui", "b.ts"), "// alpha again\n");
  writeFileSync(join(dir, "README.md"), "# hi\n");
  writeFileSync(join(dir, ".env"), "TOKEN=alpha-secret\n");
  writeFileSync(join(dir, ".gitignore"), "ignored.log\nnode_modules/\n");
  writeFileSync(join(dir, "ignored.log"), "alpha noise");
  writeFileSync(join(outside, "keep.txt"), "must survive");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});
const code = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (e) {
    return (e as { code?: string }).code;
  }
};

describe("listing", () => {
  it("lists a folder with nothing in it, as the tree needs it to drop files there", async () => {
    const { listDir } = await import("../src/files.ts");
    mkdirSync(join(dir, "emptied"));
    const names = (await listDir(dir, "")).entries.map((e) => `${e.kind}:${e.name}`);
    expect(names).toContain("dir:emptied");
    expect(names).not.toContain("dir:node_modules");
  });
});

describe("create", () => {
  it("makes an empty file and a folder, with the folders on the way", () => {
    expect(createEntry(dir, "src/new/deep/c.ts", "file")).toEqual({ path: "src/new/deep/c.ts", kind: "file" });
    expect(readFileSync(join(dir, "src/new/deep/c.ts"), "utf8")).toBe("");
    createEntry(dir, "docs", "dir");
    expect(existsSync(join(dir, "docs"))).toBe(true);
  });
  it("never replaces what exists, and refuses bad kinds and paths", () => {
    expect(code(() => createEntry(dir, "README.md", "file"))).toBe("exists");
    expect(code(() => createEntry(dir, "src", "dir"))).toBe("exists");
    expect(readFileSync(join(dir, "README.md"), "utf8")).toBe("# hi\n");
    expect(code(() => createEntry(dir, "x", "socket"))).toBe("bad_path");
    expect(code(() => createEntry(dir, "../x", "file"))).toBe("bad_path");
    expect(code(() => createEntry(dir, "/etc/x", "file"))).toBe("bad_path");
    expect(code(() => createEntry(dir, ".git/hooks/x", "file"))).toBe("bad_path");
  });
  it("does not go through a symlink out of the workspace", () => {
    symlinkSync(outside, join(dir, "leak"));
    expect(code(() => createEntry(dir, "leak/evil.txt", "file"))).toBe("bad_path");
    expect(existsSync(join(outside, "evil.txt"))).toBe(false);
    expect(code(() => createEntry(dir, "README.md/inside", "file"))).toBe("bad_path"); // a file is not a folder
  });
});

describe("rename", () => {
  it("moves a file and a folder, making the target's folders", () => {
    renameEntry(dir, "README.md", "docs/README.md");
    expect(existsSync(join(dir, "README.md"))).toBe(false);
    expect(readFileSync(join(dir, "docs/README.md"), "utf8")).toBe("# hi\n");
    renameEntry(dir, "src/ui", "src/widgets");
    expect(existsSync(join(dir, "src/widgets/b.ts"))).toBe(true);
  });
  it("never overwrites, never moves a folder into itself, and needs a source", () => {
    expect(code(() => renameEntry(dir, "README.md", "src/a.ts"))).toBe("exists");
    expect(readFileSync(join(dir, "src/a.ts"), "utf8")).toContain("Alpha");
    expect(code(() => renameEntry(dir, "src", "src/ui/src"))).toBe("bad_path");
    expect(code(() => renameEntry(dir, "README.md", "README.md"))).toBe("bad_path");
    expect(code(() => renameEntry(dir, "nope.txt", "x.txt"))).toBe("not_found");
  });
  it("does not move anything out of, or into a place outside of, the workspace", () => {
    symlinkSync(outside, join(dir, "leak"));
    expect(code(() => renameEntry(dir, "README.md", "leak/README.md"))).toBe("bad_path");
    expect(code(() => renameEntry(dir, "leak/keep.txt", "keep.txt"))).toBe("bad_path");
    expect(code(() => renameEntry(dir, "README.md", "../README.md"))).toBe("bad_path");
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("must survive");
  });
});

describe("delete", () => {
  it("deletes a file and a folder with what is in it", () => {
    expect(deleteEntry(dir, "README.md")).toEqual({ path: "README.md", kind: "file" });
    expect(deleteEntry(dir, "src")).toEqual({ path: "src", kind: "dir" });
    expect(existsSync(join(dir, "src"))).toBe(false);
  });
  it("removes a symlink without touching what it points to, and does not walk through one", () => {
    symlinkSync(outside, join(dir, "leak"));
    expect(code(() => deleteEntry(dir, "leak/keep.txt"))).toBe("bad_path");
    expect(deleteEntry(dir, "leak")).toEqual({ path: "leak", kind: "file" });
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("must survive");
  });
  it("cannot delete the root, git's folder or a path that is not there", () => {
    expect(code(() => deleteEntry(dir, ""))).toBe("bad_path");
    expect(code(() => deleteEntry(dir, "."))).toBe("bad_path");
    expect(code(() => deleteEntry(dir, ".git"))).toBe("bad_path");
    expect(code(() => deleteEntry(dir, "../x"))).toBe("bad_path");
    expect(code(() => deleteEntry(dir, "nope"))).toBe("not_found");
    expect(existsSync(join(dir, ".git"))).toBe(true);
  });
});

describe("paths and search", () => {
  it("lists every path, minus ignored files and dependencies, and secrets for a phone", async () => {
    mkdirSync(join(dir, "node_modules"));
    writeFileSync(join(dir, "node_modules", "x.js"), "x");
    const all = (await listPaths(dir)).paths;
    expect(all).toEqual([".env", ".gitignore", "README.md", "src/a.ts", "src/ui/b.ts"]);
    expect((await listPaths(dir, { phone: true })).paths).not.toContain(".env");
  });
  it("finds lines by plain text, ignoring case unless asked, with line numbers", async () => {
    const r = await searchText(dir, "alpha");
    expect(r.hits.map((h) => `${h.path}:${h.line}`).sort()).toEqual([".env:1", "src/a.ts:1", "src/ui/b.ts:1"]);
    expect(r.hits.find((h) => h.path === "src/a.ts")?.text).toBe("export const Alpha = 1;");
    expect((await searchText(dir, "alpha", { caseSensitive: true })).hits.map((h) => h.path).sort()).toEqual([".env", "src/ui/b.ts"]);
    expect((await searchText(dir, "no such text")).hits).toEqual([]);
  });
  it("treats the query as text, not a pattern or an option, and hides secrets from a phone", async () => {
    writeFileSync(join(dir, "src", "p.ts"), "a.*b (x) --help\n");
    expect((await searchText(dir, ".*")).hits.map((h) => h.path)).toEqual(["src/p.ts"]);
    expect((await searchText(dir, "--help")).hits.map((h) => h.path)).toEqual(["src/p.ts"]);
    expect((await searchText(dir, "alpha-secret", { phone: true })).hits).toEqual([]);
    expect((await searchText(dir, "alpha-secret")).hits.length).toBe(1);
  });
  it("searches by regular expression and by whole word, refuses a bad pattern, and never treats an option as one", async () => {
    writeFileSync(join(dir, "src", "w.ts"), "foo foobar\nbarfoo\nfoo-1\n");
    const at = async (q: string, o = {}) => (await searchText(dir, q, o)).hits.filter((h) => h.path === "src/w.ts").map((h) => h.line);
    expect(await at("foo")).toEqual([1, 2, 3]);
    expect(await at("foo", { word: true })).toEqual([1, 3]); // "foobar" and "barfoo" are other words
    expect(await at("^foo[a-z]+$", { regex: true })).toEqual([]); // the line is "foo foobar"
    expect(await at("foo[a-z]+", { regex: true })).toEqual([1]);
    expect(await at("foo[0-9]", { regex: true })).toEqual([]);
    expect(await at("foo-[0-9]", { regex: true })).toEqual([3]);
    expect(await searchText(dir, "(unclosed", { regex: true }).catch((e: { code: string }) => e.code)).toBe("bad_query");
    expect(await searchText(dir, "[", { regex: true }).catch((e: { code: string }) => e.code)).toBe("bad_query");
    expect(await searchText(dir, "no-such-thing-xyz", { regex: true })).toMatchObject({ hits: [] }); // no match is an answer, not an error
    expect((await searchText(dir, "--help", { regex: true })).hits).toEqual([]); // still an argument to -e
    // a pattern that would hang a backtracking engine returns at once
    writeFileSync(join(dir, "src", "evil.txt"), `${"a".repeat(40)}!\n`);
    const t = Date.now();
    await searchText(dir, "(a+)+$", { regex: true });
    expect(Date.now() - t).toBeLessThan(5000);
  });
  it("refuses a regular expression in a plain folder, and does whole-word search there", async () => {
    const plain = mkdtempSync(join(tmpdir(), "manta-plain3-"));
    writeFileSync(join(plain, "a.txt"), "foo foobar\nbarfoo\n");
    expect(await searchText(plain, "fo+", { regex: true }).catch((e: { code: string }) => e.code)).toBe("bad_query");
    expect((await searchText(plain, "foo", { word: true })).hits.map((h) => h.line)).toEqual([1]);
    rmSync(plain, { recursive: true, force: true });
  });
  it("refuses an empty, long or multi-line query, and caps the number of hits", async () => {
    for (const bad of ["", "x".repeat(201), "a\nb", 5]) expect(await searchText(dir, bad).catch((e: { code: string }) => e.code)).toBe("bad_query");
    writeFileSync(join(dir, "many.txt"), "needle\n".repeat(MAX_HITS + 50));
    const r = await searchText(dir, "needle");
    expect(r.hits.length).toBe(MAX_HITS);
    expect(r.truncated).toBe(true);
  });
  it("works in a plain folder that is not a git checkout", async () => {
    const plain = mkdtempSync(join(tmpdir(), "manta-plain2-"));
    mkdirSync(join(plain, "sub"));
    writeFileSync(join(plain, "sub", "t.txt"), "Find ME\nnot here\n");
    expect((await searchText(plain, "find me")).hits).toEqual([{ path: "sub/t.txt", line: 1, text: "Find ME" }]);
    expect((await listPaths(plain)).paths).toEqual(["sub/t.txt"]);
    rmSync(plain, { recursive: true, force: true });
  });
});
