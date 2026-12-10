import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join, sep } from "node:path";
import { GitError, git, gitStatus } from "./git.ts";

/**
 * Reading and editing the files of a workspace from the daemon, for the phone's Files screen (M3 #5, ADR 0008). Everything
 * is resolved here, on the daemon: a path from a request is untrusted, so it is checked against the workspace root after
 * symlinks are resolved. Only regular files are read or written; a symlink is listed but never followed.
 */

export const MAX_LIST_ENTRIES = 1000;
export const MAX_READ_BYTES = 256 * 1024;
export const MAX_EDIT_BYTES = 256 * 1024;

export type FileErrorCode = "bad_path" | "not_found" | "not_a_file" | "not_a_directory" | "binary_file" | "not_text" | "hidden_file" | "too_large" | "changed" | "exists" | "bad_query";

export class FileError extends Error {
  readonly code: FileErrorCode;
  constructor(code: FileErrorCode, message: string) {
    super(message);
    this.name = "FileError";
    this.code = code;
  }
}

/** Never shown: git's own directory and installed dependencies. */
const NEVER_LISTED = new Set([".git", "node_modules"]);

/** Names that usually hold a secret. A phone is never given their content (the owner's computer is not restricted). */
export function looksSecret(name: string): boolean {
  const n = name.toLowerCase();
  if (n === ".env" || (n.startsWith(".env.") && !/\.(example|sample|template|dist)$/.test(n))) return true;
  if (/\.(pem|key|p12|pfx|keystore|jks|ppk|kdbx)$/.test(n)) return true;
  if (/^id_(rsa|dsa|ecdsa|ed25519)(?!.*\.pub$)/.test(n)) return true;
  return [".npmrc", ".netrc", ".pypirc", ".git-credentials", "credentials", "credentials.json", "secrets.json", "secrets.yml", "secrets.yaml"].includes(n);
}

/** A workspace-relative path in `/` form, or a FileError: no absolute paths, no `..`, no NUL, nothing inside `.git`. */
export function cleanPath(input: unknown, opts: { allowEmpty?: boolean } = {}): string {
  if (typeof input !== "string" || input.includes("\0") || input.includes("\\") || input.length > 4096) throw new FileError("bad_path", "that is not a valid path");
  if (input.startsWith("/")) throw new FileError("bad_path", "paths are relative to the workspace");
  const parts = input.split("/").filter((p) => p !== "" && p !== ".");
  if (parts.some((p) => p === "..")) throw new FileError("bad_path", "a path may not leave the workspace");
  if (parts.some((p) => p === ".git")) throw new FileError("bad_path", "git's own directory is not available");
  if (!parts.length && !opts.allowEmpty) throw new FileError("bad_path", "a file path is needed");
  return parts.join("/");
}

/** The real path of `rel` under `root`, which must stay inside the real root (a symlink may not lead out of it). */
function resolveInside(root: string, rel: string): { real: string; rootReal: string } {
  const rootReal = realpathSync(root);
  const full = rel ? join(rootReal, ...rel.split("/")) : rootReal;
  let real: string;
  try {
    real = realpathSync(full);
  } catch {
    throw new FileError("not_found", `no such file: ${rel || "."}`);
  }
  if (real !== rootReal && !real.startsWith(rootReal + sep)) throw new FileError("bad_path", "a path may not leave the workspace");
  return { real, rootReal };
}

export type Entry = { name: string; kind: "dir" | "file" | "link"; size?: number; hidden?: "secret" };
export type Listing = { path: string; entries: Entry[]; truncated: boolean };

/** What is directly inside `dir` (a workspace-relative path, "" for the root): ignored files are left out when the workspace is a git checkout. */
export async function listDir(root: string, dir: unknown, opts: { phone?: boolean } = {}): Promise<Listing> {
  const rel = cleanPath(dir, { allowEmpty: true });
  const { real } = resolveInside(root, rel);
  if (!lstatSync(real).isDirectory()) throw new FileError("not_a_directory", `${rel || "."} is not a directory`);
  const names = new Set<string>();
  try {
    // Tracked and untracked files, minus what .gitignore hides; one child name per path under `dir`.
    const out = await git(real, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--full-name", "--", "."]);
    const prefix = rel ? `${rel}/` : "";
    for (const p of out.split("\0")) {
      if (!p || !p.startsWith(prefix)) continue;
      const name = p.slice(prefix.length).split("/")[0]!;
      if (name) names.add(name);
    }
    // Git knows files, not folders: a folder with nothing in it (a new one, or one a file was just moved out of) is listed too.
    for (const d of readdirSync(real, { withFileTypes: true })) {
      if (d.isDirectory() && !NEVER_LISTED.has(d.name) && readdirSync(join(real, d.name)).length === 0) names.add(d.name);
    }
  } catch {
    for (const d of readdirSync(real)) names.add(d); // not a git checkout (a plain folder workspace)
  }
  const entries: Entry[] = [];
  for (const name of [...names].sort((a, b) => a.localeCompare(b))) {
    if (NEVER_LISTED.has(name)) continue;
    let st;
    try {
      st = lstatSync(join(real, name));
    } catch {
      continue; // tracked but deleted
    }
    const secret = opts.phone === true && st.isFile() && looksSecret(name);
    entries.push({ name, kind: st.isSymbolicLink() ? "link" : st.isDirectory() ? "dir" : "file", ...(st.isFile() ? { size: st.size } : {}), ...(secret ? { hidden: "secret" as const } : {}) });
  }
  entries.sort((a, b) => Number(b.kind === "dir") - Number(a.kind === "dir") || a.name.localeCompare(b.name));
  const truncated = entries.length > MAX_LIST_ENTRIES;
  return { path: rel, entries: entries.slice(0, MAX_LIST_ENTRIES), truncated };
}

export type FileText = { path: string; size: number; text: string; truncated: boolean; version: string };

const versionOf = (buf: Buffer): string => createHash("sha256").update(buf).digest("hex").slice(0, 16);

function regularFile(root: string, path: unknown, phone: boolean): { rel: string; real: string } {
  const rel = cleanPath(path);
  if (phone && looksSecret(basename(rel))) throw new FileError("hidden_file", "this file looks like it holds a secret, so it is not shown on a phone");
  const { real, rootReal } = resolveInside(root, rel);
  const st = lstatSync(join(rootReal, ...rel.split("/")));
  if (st.isSymbolicLink() || !lstatSync(real).isFile()) throw new FileError("not_a_file", `${rel} is not a regular file`);
  return { rel, real };
}

/** A file as text, at most MAX_READ_BYTES of it (`truncated` says so). Binary content is refused; `version` identifies the whole file's bytes for a later edit. */
export function readText(root: string, path: unknown, opts: { phone?: boolean } = {}): FileText {
  const { rel, real } = regularFile(root, path, opts.phone === true);
  const buf = readFileSync(real);
  if (buf.subarray(0, 8192).includes(0)) throw new FileError("binary_file", "this looks like a binary file");
  const head = buf.length > MAX_READ_BYTES ? buf.subarray(0, MAX_READ_BYTES) : buf;
  let text: string;
  try {
    // A cut in the middle of a multi-byte character is fine for a preview; the strict check is for a whole file.
    text = new TextDecoder("utf-8", { fatal: buf.length <= MAX_READ_BYTES }).decode(head);
  } catch {
    throw new FileError("not_text", "this file is not UTF-8 text");
  }
  return { path: rel, size: buf.length, text, truncated: buf.length > MAX_READ_BYTES, version: versionOf(buf) };
}

/**
 * Replaces the text of an existing regular file. `version` must be the one the reader saw (so a change made meanwhile, by an
 * agent or on the computer, is not overwritten); a file that was only shown in part cannot be edited.
 */
export function writeText(root: string, path: unknown, text: unknown, version: unknown, opts: { phone?: boolean } = {}): { path: string; bytes: number; previous_bytes: number; version: string } {
  if (typeof text !== "string") throw new FileError("not_text", "the new content must be text");
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length > MAX_EDIT_BYTES) throw new FileError("too_large", `a quick edit is limited to ${MAX_EDIT_BYTES / 1024} KiB`);
  if (bytes.includes(0)) throw new FileError("not_text", "the new content must be text");
  const { rel, real } = regularFile(root, path, opts.phone === true);
  const current = readFileSync(real);
  if (current.length > MAX_EDIT_BYTES || current.subarray(0, 8192).includes(0)) throw new FileError("too_large", "this file is too large or not text to edit here");
  if (typeof version !== "string" || version !== versionOf(current)) throw new FileError("changed", "the file changed since you opened it; open it again");
  writeFileSync(real, bytes); // in place: keeps the mode, and `real` is a checked regular file inside the workspace
  return { path: rel, bytes: bytes.length, previous_bytes: current.length, version: versionOf(bytes) };
}

// --- creating, renaming and deleting (the owner at a computer; never a phone), and finding things ---

/** The real directory that holds `rel`, created as needed, never through a symlink and never outside the root. */
function parentDir(root: string, rel: string, create: boolean): { dir: string; name: string; rootReal: string } {
  const rootReal = realpathSync(root);
  const parts = rel.split("/");
  const name = parts.pop()!;
  let dir = rootReal;
  for (const part of parts) {
    const next = join(dir, part);
    let st;
    try {
      st = lstatSync(next);
    } catch {
      if (!create) throw new FileError("not_found", `no such folder: ${rel}`);
      mkdirSync(next);
      dir = next;
      continue;
    }
    if (st.isSymbolicLink() || !st.isDirectory()) throw new FileError("bad_path", `${part} is not a plain folder`);
    dir = next;
  }
  return { dir, name, rootReal };
}

const exists = (p: string): boolean => {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
};

/** A new empty file or folder (missing folders on the way are made). It never replaces anything: an existing path is an error. */
export function createEntry(root: string, path: unknown, kind: unknown): { path: string; kind: "file" | "dir" } {
  const rel = cleanPath(path);
  if (kind !== "file" && kind !== "dir") throw new FileError("bad_path", "say whether to create a file or a folder");
  const { dir, name } = parentDir(root, rel, true);
  const target = join(dir, name);
  if (exists(target)) throw new FileError("exists", `${rel} already exists`);
  if (kind === "dir") mkdirSync(target);
  else writeFileSync(target, "", { flag: "wx" });
  return { path: rel, kind };
}

/** Moves a file or folder to a new path (missing folders on the way are made). It never overwrites, and a folder cannot move into itself. */
export function renameEntry(root: string, from: unknown, to: unknown): { from: string; to: string } {
  const src = cleanPath(from);
  const dst = cleanPath(to);
  if (src === dst) throw new FileError("bad_path", "that is already its name");
  if (dst.startsWith(`${src}/`)) throw new FileError("bad_path", "a folder cannot move into itself");
  const a = parentDir(root, src, false);
  const source = join(a.dir, a.name);
  if (!exists(source)) throw new FileError("not_found", `no such file: ${src}`);
  const b = parentDir(root, dst, true);
  const target = join(b.dir, b.name);
  if (exists(target)) throw new FileError("exists", `${dst} already exists`);
  renameSync(source, target);
  return { from: src, to: dst };
}

/** Deletes a file, a link (the link, not what it points to) or a folder with everything in it. The workspace root itself cannot be deleted. */
export function deleteEntry(root: string, path: unknown): { path: string; kind: "file" | "dir" } {
  const rel = cleanPath(path);
  const { dir, name } = parentDir(root, rel, false);
  const target = join(dir, name);
  let st;
  try {
    st = lstatSync(target);
  } catch {
    throw new FileError("not_found", `no such file: ${rel}`);
  }
  if (st.isDirectory()) {
    rmSync(target, { recursive: true });
    return { path: rel, kind: "dir" };
  }
  unlinkSync(target);
  return { path: rel, kind: "file" };
}

export const MAX_PATHS = 20000;
export const MAX_HITS = 200;
const MAX_SEARCH_FILE = 1024 * 1024;

/** A plain-folder fallback for what git would list: files only, depth first, stops at `limit`. */
function walk(root: string, limit: number): string[] {
  const out: string[] = [];
  const visit = (dir: string, prefix: string): void => {
    for (const d of readdirSync(dir, { withFileTypes: true })) {
      if (out.length >= limit) return;
      if (NEVER_LISTED.has(d.name)) continue;
      if (d.isDirectory()) visit(join(dir, d.name), `${prefix}${d.name}/`);
      else if (d.isFile()) out.push(`${prefix}${d.name}`);
    }
  };
  visit(root, "");
  return out;
}

/** Every file path of the workspace (tracked and untracked, minus what .gitignore hides), for "go to file". */
export async function listPaths(root: string, opts: { phone?: boolean } = {}): Promise<{ paths: string[]; truncated: boolean }> {
  const rootReal = realpathSync(root);
  let all: string[];
  try {
    all = (await git(rootReal, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--full-name"])).split("\0").filter(Boolean);
  } catch {
    all = walk(rootReal, MAX_PATHS + 1);
  }
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const p of all) {
    if (seen.has(p) || p.split("/").some((part) => NEVER_LISTED.has(part))) continue;
    if (opts.phone === true && looksSecret(basename(p))) continue;
    seen.add(p);
    paths.push(p);
  }
  paths.sort((a, b) => a.localeCompare(b));
  return { paths: paths.slice(0, MAX_PATHS), truncated: paths.length > MAX_PATHS };
}

export type SearchHit = { path: string; line: number; text: string };

/**
 * Lines that contain `query` in the text files of the workspace: plain text by default; with `regex`, a POSIX extended regular
 * expression run by `git grep -E` (which does not backtrack, so a pattern cannot hang the daemon; it needs a git workspace);
 * with `word`, only whole words.
 */
export async function searchText(root: string, query: unknown, opts: { caseSensitive?: boolean; regex?: boolean; word?: boolean; phone?: boolean } = {}): Promise<{ hits: SearchHit[]; truncated: boolean }> {
  if (typeof query !== "string" || query.length < 1 || query.length > 200 || /[\0\n\r]/.test(query)) throw new FileError("bad_query", "search for 1 to 200 characters on one line");
  const rootReal = realpathSync(root);
  const clip = (t: string): string => (t.length > 240 ? `${t.slice(0, 240)}…` : t);
  const hits: SearchHit[] = [];
  const keep = (path: string): boolean => !path.split("/").some((part) => NEVER_LISTED.has(part)) && !(opts.phone === true && looksSecret(basename(path)));
  const inGit = (await gitStatus(rootReal, ["rev-parse", "--is-inside-work-tree"])).code === 0;
  if (inGit) {
    const args = ["grep", "-n", "-I", opts.regex ? "-E" : "-F", "-z", "--no-color", "--untracked", ...(opts.caseSensitive ? [] : ["-i"]), ...(opts.word ? ["-w"] : []), "-e", query, "--", "."];
    let out = "";
    try {
      out = await git(rootReal, args);
    } catch (err) {
      // git grep exits 1 with nothing on stderr when there is no match; a message on stderr means the query was refused.
      if (!(err instanceof GitError)) throw err;
      if (err.stderr) throw new FileError("bad_query", opts.regex ? "that is not a valid regular expression" : "the search failed");
    }
    for (const row of out.split("\n")) {
      const [path, line, ...rest] = row.split("\0");
      if (!path || !line || !keep(path)) continue;
      hits.push({ path, line: Number(line), text: clip(rest.join("\0")) });
      if (hits.length > MAX_HITS) break;
    }
  } else {
    if (opts.regex) throw new FileError("bad_query", "regular expressions need a git workspace");
    const needle = opts.caseSensitive ? query : query.toLowerCase();
    // A literal wrapped so that it must sit between non-word characters (the query is escaped: it is never a pattern here).
    const whole = opts.word ? new RegExp(`(?<![\\w])${query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w])`, opts.caseSensitive ? "" : "i") : null;
    for (const path of walk(rootReal, MAX_PATHS)) {
      if (hits.length > MAX_HITS) break;
      if (!keep(path)) continue;
      const full = join(rootReal, ...path.split("/"));
      let buf: Buffer;
      try {
        if (statSync(full).size > MAX_SEARCH_FILE) continue;
        buf = readFileSync(full);
      } catch {
        continue;
      }
      if (buf.subarray(0, 8192).includes(0)) continue;
      buf.toString("utf8").split("\n").forEach((text, i) => {
        if (whole ? whole.test(text) : (opts.caseSensitive ? text : text.toLowerCase()).includes(needle)) hits.push({ path, line: i + 1, text: clip(text) });
      });
    }
  }
  return { hits: hits.slice(0, MAX_HITS), truncated: hits.length > MAX_HITS };
}

export type FileCommit = { hash: string; short: string; author: string; date: string; subject: string };
export const MAX_HISTORY = 50;
const REV = /^[0-9a-f]{7,40}$/;

/** The commits that touched a file, newest first (renames followed). Empty for a file git does not know. */
export async function fileHistory(root: string, path: unknown, opts: { phone?: boolean } = {}): Promise<{ commits: FileCommit[]; truncated: boolean }> {
  const rel = cleanPath(path);
  if (opts.phone && looksSecret(basename(rel))) throw new FileError("hidden_file", "this file looks like it holds a secret, so it is not shown on a phone");
  const rootReal = realpathSync(root);
  // %x1f / %x1e separate fields and records, so a subject can hold anything.
  const out = await gitStatus(rootReal, ["log", "--follow", `-n${MAX_HISTORY + 1}`, "--no-color", "--format=%H%x1f%an%x1f%aI%x1f%s%x1e", "--", rel]);
  if (out.code !== 0) return { commits: [], truncated: false };
  const rows = out.stdout.split("\x1e").map((r) => r.trim()).filter(Boolean);
  const commits = rows.slice(0, MAX_HISTORY).map((r) => {
    const [hash = "", author = "", date = "", subject = ""] = r.split("\x1f");
    return { hash, short: hash.slice(0, 8), author, date, subject: subject.slice(0, 200) };
  });
  return { commits, truncated: rows.length > MAX_HISTORY };
}

/** What one commit did to one file, as a unified diff text (capped like a file read). */
export async function fileCommitPatch(root: string, path: unknown, rev: unknown, opts: { phone?: boolean } = {}): Promise<{ patch: string; truncated: boolean }> {
  const rel = cleanPath(path);
  if (typeof rev !== "string" || !REV.test(rev)) throw new FileError("bad_query", "that is not a commit id");
  if (opts.phone && looksSecret(basename(rel))) throw new FileError("hidden_file", "this file looks like it holds a secret, so it is not shown on a phone");
  const rootReal = realpathSync(root);
  const out = await gitStatus(rootReal, ["show", "--no-color", "--format=", "--no-ext-diff", "--no-textconv", rev, "--", rel]);
  if (out.code !== 0) throw new FileError("not_found", "no such commit");
  const truncated = out.stdout.length > MAX_READ_BYTES;
  return { patch: truncated ? out.stdout.slice(0, MAX_READ_BYTES) : out.stdout, truncated };
}

/** The text of a file as one commit had it (to put back in the editor, never written by this call). */
export async function fileAtCommit(root: string, path: unknown, rev: unknown, opts: { phone?: boolean } = {}): Promise<{ text: string }> {
  const rel = cleanPath(path);
  if (typeof rev !== "string" || !REV.test(rev)) throw new FileError("bad_query", "that is not a commit id");
  if (opts.phone && looksSecret(basename(rel))) throw new FileError("hidden_file", "this file looks like it holds a secret, so it is not shown on a phone");
  const rootReal = realpathSync(root);
  let buf: string;
  try {
    buf = await git(rootReal, ["show", "--no-textconv", `${rev}:${rel}`]);
  } catch {
    throw new FileError("not_found", "the file did not exist under this name in that commit");
  }
  if (Buffer.byteLength(buf) > MAX_READ_BYTES) throw new FileError("too_large", "that version is too large to bring back here");
  if (buf.includes("\0")) throw new FileError("binary_file", "that version is not text");
  return { text: buf };
}
