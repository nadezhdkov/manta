import type { FileEntry } from "../api/types.ts";

export type TreeRow = { path: string; name: string; depth: number; kind: FileEntry["kind"]; open: boolean; hidden: boolean };

/**
 * The visible rows of the file tree: folders first, then files, each sorted by name; a folder's children appear only while it is
 * open and its listing has been loaded. `listings` maps a folder path ("" is the root) to its entries.
 */
export function treeRows(listings: ReadonlyMap<string, FileEntry[]>, open: ReadonlySet<string>, dir = "", depth = 0): TreeRow[] {
  const entries = listings.get(dir) ?? [];
  const sorted = [...entries].sort((a, b) => (a.kind === "dir" ? 0 : 1) - (b.kind === "dir" ? 0 : 1) || a.name.localeCompare(b.name));
  const rows: TreeRow[] = [];
  for (const e of sorted) {
    const path = dir ? `${dir}/${e.name}` : e.name;
    const isOpen = e.kind === "dir" && open.has(path);
    rows.push({ path, name: e.name, depth, kind: e.kind, open: isOpen, hidden: !!e.hidden });
    if (isOpen) rows.push(...treeRows(listings, open, path, depth + 1));
  }
  return rows;
}
