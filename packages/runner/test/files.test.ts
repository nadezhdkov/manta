import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileError, MAX_EDIT_BYTES, MAX_READ_BYTES, cleanPath, listDir, looksSecret, readText, writeText } from "../src/files.ts";

let dir: string;
let outside: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "manta-files-"));
  outside = mkdtempSync(join(tmpdir(), "manta-outside-"));
  execFileSync("git", ["init", "-q", dir]);
  mkdirSync(join(dir, "src"));
  mkdirSync(join(dir, "node_modules"));
  writeFileSync(join(dir, "src", "a.ts"), "export const a = 1;\n");
  writeFileSync(join(dir, "README.md"), "# hi\n");
  writeFileSync(join(dir, ".env"), "TOKEN=abc\n");
  writeFileSync(join(dir, ".env.example"), "TOKEN=\n");
  writeFileSync(join(dir, "node_modules", "x.js"), "x");
  writeFileSync(join(dir, ".gitignore"), "ignored.log\n");
  writeFileSync(join(dir, "ignored.log"), "noise");
  writeFileSync(join(outside, "secret.txt"), "outside the workspace");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

const code = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (e) {
    return e instanceof FileError ? e.code : `other:${String(e)}`;
  }
  return undefined;
};

describe("paths", () => {
  it("refuses absolute paths, .., NUL, backslashes, .git and empty file paths", () => {
    for (const p of ["/etc/passwd", "../x", "a/../../x", "a\0b", "a\\b", ".git/config", "src/.git/x", ""]) expect(code(() => cleanPath(p)), p).toBe("bad_path");
    expect(code(() => cleanPath(5))).toBe("bad_path");
    expect(cleanPath("./src//a.ts")).toBe("src/a.ts");
    expect(cleanPath("", { allowEmpty: true })).toBe("");
  });
  it("does not follow a symlink out of the workspace, for a file or a directory", async () => {
    symlinkSync(join(outside, "secret.txt"), join(dir, "leak.txt"));
    symlinkSync(outside, join(dir, "leakdir"));
    expect(code(() => readText(dir, "leak.txt"))).toBe("bad_path");
    expect(code(() => readText(dir, "leakdir/secret.txt"))).toBe("bad_path");
    await expect(listDir(dir, "leakdir")).rejects.toMatchObject({ code: "bad_path" });
    expect(code(() => writeText(dir, "leak.txt", "x", "v"))).toBe("bad_path");
    expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("outside the workspace");
  });
  it("does not read through a symlink that stays inside the workspace either (only regular files)", () => {
    symlinkSync(join(dir, "README.md"), join(dir, "link.md"));
    expect(code(() => readText(dir, "link.md"))).toBe("not_a_file");
  });
});

describe("listing", () => {
  it("lists a directory's children, folders first, leaving out .git, node_modules and what .gitignore hides", async () => {
    const root = await listDir(dir, "");
    expect(root.entries.map((e) => e.name)).toEqual(["src", ".env", ".env.example", ".gitignore", "README.md"]);
    expect(root.entries[0]).toMatchObject({ kind: "dir" });
    expect((await listDir(dir, "src")).entries.map((e) => e.name)).toEqual(["a.ts"]);
  });
  it("marks files that look like secrets as hidden for a phone only", async () => {
    const phone = await listDir(dir, "", { phone: true });
    expect(phone.entries.find((e) => e.name === ".env")?.hidden).toBe("secret");
    expect(phone.entries.find((e) => e.name === ".env.example")?.hidden).toBeUndefined();
    expect((await listDir(dir, "")).entries.find((e) => e.name === ".env")?.hidden).toBeUndefined();
  });
  it("lists a plain folder that is not a git checkout", async () => {
    const plain = mkdtempSync(join(tmpdir(), "manta-plain-"));
    writeFileSync(join(plain, "x.txt"), "x");
    expect((await listDir(plain, "")).entries.map((e) => e.name)).toEqual(["x.txt"]);
    rmSync(plain, { recursive: true, force: true });
  });
  it("is not a directory / not found errors", async () => {
    await expect(listDir(dir, "README.md")).rejects.toMatchObject({ code: "not_a_directory" });
    await expect(listDir(dir, "nope")).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("secrets", () => {
  it("recognises the usual secret files and not their examples or public halves", () => {
    for (const n of [".env", ".env.local", "server.pem", "id_rsa", "id_ed25519", ".npmrc", "credentials.json", "my.key"]) expect(looksSecret(n), n).toBe(true);
    for (const n of [".env.example", ".env.sample", "id_rsa.pub", "README.md", "keyboard.ts", "environment.ts"]) expect(looksSecret(n), n).toBe(false);
  });
  it("refuses to read or write them for a phone, but not for the owner", () => {
    expect(code(() => readText(dir, ".env", { phone: true }))).toBe("hidden_file");
    expect(readText(dir, ".env").text).toContain("TOKEN");
    expect(code(() => writeText(dir, ".env", "x", "v", { phone: true }))).toBe("hidden_file");
  });
});

describe("reading", () => {
  it("returns the text with a version and the size", () => {
    const r = readText(dir, "src/a.ts");
    expect(r).toMatchObject({ path: "src/a.ts", text: "export const a = 1;\n", truncated: false, size: 20 });
    expect(r.version).toMatch(/^[0-9a-f]{16}$/);
  });
  it("refuses binary content and non-UTF-8 text", () => {
    writeFileSync(join(dir, "pic.bin"), Buffer.from([0x89, 0x50, 0x00, 0x01]));
    writeFileSync(join(dir, "latin.txt"), Buffer.from([0x63, 0x61, 0x66, 0xe9]));
    expect(code(() => readText(dir, "pic.bin"))).toBe("binary_file");
    expect(code(() => readText(dir, "latin.txt"))).toBe("not_text");
  });
  it("shows only the first part of a large file, and says so", () => {
    writeFileSync(join(dir, "big.txt"), "a".repeat(MAX_READ_BYTES + 10));
    const r = readText(dir, "big.txt");
    expect(r.truncated).toBe(true);
    expect(r.text.length).toBe(MAX_READ_BYTES);
    expect(r.size).toBe(MAX_READ_BYTES + 10);
  });
  it("is not found / not a file", () => {
    expect(code(() => readText(dir, "missing.txt"))).toBe("not_found");
    expect(code(() => readText(dir, "src"))).toBe("not_a_file");
  });
});

describe("writing", () => {
  it("replaces the text when the version is the one that was read, and returns the new version", () => {
    const before = readText(dir, "src/a.ts");
    const done = writeText(dir, "src/a.ts", "export const a = 2;\n", before.version);
    expect(done).toMatchObject({ path: "src/a.ts", bytes: 20, previous_bytes: 20 });
    expect(readFileSync(join(dir, "src", "a.ts"), "utf8")).toBe("export const a = 2;\n");
    expect(readText(dir, "src/a.ts").version).toBe(done.version);
  });
  it("refuses a stale version, so a change made meanwhile is not overwritten", () => {
    const before = readText(dir, "src/a.ts");
    writeFileSync(join(dir, "src", "a.ts"), "changed elsewhere\n");
    expect(code(() => writeText(dir, "src/a.ts", "mine", before.version))).toBe("changed");
    expect(readFileSync(join(dir, "src", "a.ts"), "utf8")).toBe("changed elsewhere\n");
  });
  it("refuses too much text, NUL, non-string, a new file and a directory", () => {
    const v = readText(dir, "src/a.ts").version;
    expect(code(() => writeText(dir, "src/a.ts", "a".repeat(MAX_EDIT_BYTES + 1), v))).toBe("too_large");
    expect(code(() => writeText(dir, "src/a.ts", "a\0b", v))).toBe("not_text");
    expect(code(() => writeText(dir, "src/a.ts", 5, v))).toBe("not_text");
    expect(code(() => writeText(dir, "src/new.ts", "x", v))).toBe("not_found");
    expect(code(() => writeText(dir, "src", "x", v))).toBe("not_a_file");
  });
  it("refuses to edit a file that was only shown in part", () => {
    writeFileSync(join(dir, "big.txt"), "a".repeat(MAX_EDIT_BYTES + 1));
    expect(code(() => writeText(dir, "big.txt", "x", readText(dir, "big.txt").version))).toBe("too_large");
  });
});
