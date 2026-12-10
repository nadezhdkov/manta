import type { FileDiff } from "../api/types.ts";

/** What the editor draws for one file the agent (or anyone) changed: lines added, and lines removed shown before the line that follows them. */
export type ChangeMarks = {
  /** 1-based line numbers (in the file as it is now) of added lines. */
  added: number[];
  /** Removed lines, drawn before line `before` (1-based; `lines + 1` means after the last line). */
  removed: Array<{ before: number; lines: string[] }>;
};

export const NO_MARKS: ChangeMarks = { added: [], removed: [] };

/** Reads a file's diff hunks into marks. Binary or empty diffs give none. */
export function marksOf(file: FileDiff | undefined): ChangeMarks {
  if (!file || file.binary) return NO_MARKS;
  const added: number[] = [];
  const removed: ChangeMarks["removed"] = [];
  for (const hunk of file.hunks) {
    let pending: string[] = [];
    let lastNew = 0;
    for (const l of hunk.lines) {
      if (l.kind === "del") {
        pending.push(l.text);
        continue;
      }
      if (l.new === null) continue;
      if (pending.length) removed.push({ before: l.new, lines: pending }), (pending = []);
      if (l.kind === "add") added.push(l.new);
      lastNew = l.new;
    }
    if (pending.length) removed.push({ before: lastNew + 1, lines: pending });
  }
  return { added, removed };
}

export const hasMarks = (m: ChangeMarks): boolean => m.added.length > 0 || m.removed.length > 0;

/** Paths with changes, and the folders that contain them, for the markers in the file tree. */
export function changedTree(files: readonly FileDiff[]): { files: Map<string, FileDiff["status"]>; dirs: Set<string> } {
  const out = { files: new Map<string, FileDiff["status"]>(), dirs: new Set<string>() };
  for (const f of files) {
    out.files.set(f.path, f.status);
    const parts = f.path.split("/");
    for (let i = 1; i < parts.length; i++) out.dirs.add(parts.slice(0, i).join("/"));
  }
  return out;
}
