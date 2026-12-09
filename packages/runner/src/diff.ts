import { open, stat } from "node:fs/promises";
import { join } from "node:path";
import { git } from "./git.ts";
import { changedFiles } from "./changes.ts";

/**
 * What a workspace changed since its base commit, file by file, as hunks of lines a review screen can draw: committed,
 * staged, unstaged and untracked files together (the same set `changedFiles` lists). Bounded: a file shows at most
 * `MAX_LINES_PER_FILE` lines and a workspace at most `MAX_FILES` files, and says so when it was cut.
 */

export const MAX_FILES = 300;
export const MAX_LINES_PER_FILE = 2000;
const MAX_UNTRACKED_BYTES = 256 * 1024;

export type DiffLine = { kind: "context" | "add" | "del"; old: number | null; new: number | null; text: string };
export type DiffHunk = { header: string; lines: DiffLine[] };
export type FileDiff = {
  path: string;
  status: "added" | "modified" | "deleted";
  binary: boolean;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
  /** The file had more lines than are shown. */
  truncated: boolean;
};
export type WorkspaceDiff = { base: string; files: FileDiff[]; omitted: number };

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/;

/** Parses the output of `git diff` (one or many files) into file diffs. Pure: the tests feed it text. */
export function parseUnifiedDiff(text: string): FileDiff[] {
  const files: FileDiff[] = [];
  let file: FileDiff | undefined;
  let hunk: DiffHunk | undefined;
  let oldNo = 0;
  let newNo = 0;
  let shown = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const m = /^diff --git a\/(.+) b\/\1$/.exec(line);
      file = { path: m?.[1] ?? line.slice(11), status: "modified", binary: false, additions: 0, deletions: 0, hunks: [], truncated: false };
      files.push(file);
      hunk = undefined;
      shown = 0;
      continue;
    }
    if (!file) continue;
    if (!hunk) {
      if (line.startsWith("new file mode")) file.status = "added";
      else if (line.startsWith("deleted file mode")) file.status = "deleted";
      else if (line.startsWith("Binary files ") || line.startsWith("GIT binary patch")) file.binary = true;
      else if (line.startsWith("+++ b/")) file.path = line.slice(6);
      else if (line.startsWith("--- a/") && file.status === "deleted") file.path = line.slice(6);
    }
    const h = HUNK.exec(line);
    if (h) {
      oldNo = Number(h[1]);
      newNo = Number(h[2]);
      hunk = { header: line, lines: [] };
      file.hunks.push(hunk);
      continue;
    }
    if (!hunk || line.startsWith("\\")) continue; // "\ No newline at end of file"
    const kind = line[0] === "+" ? "add" : line[0] === "-" ? "del" : line[0] === " " ? "context" : undefined;
    if (!kind) continue;
    if (kind === "add") file.additions++;
    else if (kind === "del") file.deletions++;
    if (shown >= MAX_LINES_PER_FILE) {
      file.truncated = true;
      continue;
    }
    shown++;
    hunk.lines.push({ kind, old: kind === "add" ? null : oldNo, new: kind === "del" ? null : newNo, text: line.slice(1) });
    if (kind !== "add") oldNo++;
    if (kind !== "del") newNo++;
  }
  return files;
}

/** A file git does not track yet, shown as all added. Binary or huge files are listed without lines. */
async function untrackedDiff(cwd: string, path: string): Promise<FileDiff> {
  const base: FileDiff = { path, status: "added", binary: false, additions: 0, deletions: 0, hunks: [], truncated: false };
  const full = join(cwd, path);
  const info = await stat(full).catch(() => undefined);
  if (!info?.isFile()) return base; // a symlink or something that went away: listed, not read
  const fh = await open(full, "r");
  try {
    const buf = Buffer.alloc(Math.min(info.size, MAX_UNTRACKED_BYTES));
    await fh.read(buf, 0, buf.length, 0);
    if (buf.includes(0)) return { ...base, binary: true };
    const lines = buf.toString("utf8").split("\n");
    if (lines.at(-1) === "") lines.pop();
    const shown = lines.slice(0, MAX_LINES_PER_FILE);
    return {
      ...base,
      additions: lines.length,
      truncated: info.size > MAX_UNTRACKED_BYTES || lines.length > MAX_LINES_PER_FILE,
      hunks: shown.length ? [{ header: `@@ -0,0 +1,${shown.length} @@`, lines: shown.map((text, i) => ({ kind: "add" as const, old: null, new: i + 1, text })) }] : [],
    };
  } finally {
    await fh.close();
  }
}

export async function workspaceDiff(cwd: string, baseCommit: string): Promise<WorkspaceDiff> {
  const paths = await changedFiles(cwd, baseCommit);
  const tracked = parseUnifiedDiff(await git(cwd, ["-c", "core.quotepath=false", "diff", "--no-color", "--no-ext-diff", "--no-renames", "-U3", baseCommit, "--"]));
  const byPath = new Map(tracked.map((f) => [f.path, f]));
  const files: FileDiff[] = [];
  for (const p of paths.slice(0, MAX_FILES)) files.push(byPath.get(p) ?? (await untrackedDiff(cwd, p)));
  return { base: baseCommit, files, omitted: Math.max(0, paths.length - MAX_FILES) };
}
