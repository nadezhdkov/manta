import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, join, sep } from "node:path";
import { git } from "./git.ts";

/**
 * Reading and editing the files of a workspace from the daemon, for the phone's Files screen (M3 #5, ADR 0008). Everything
 * is resolved here, on the daemon: a path from a request is untrusted, so it is checked against the workspace root after
 * symlinks are resolved. Only regular files are read or written; a symlink is listed but never followed.
 */

export const MAX_LIST_ENTRIES = 1000;
export const MAX_READ_BYTES = 256 * 1024;
export const MAX_EDIT_BYTES = 256 * 1024;

export type FileErrorCode = "bad_path" | "not_found" | "not_a_file" | "not_a_directory" | "binary_file" | "not_text" | "hidden_file" | "too_large" | "changed";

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
