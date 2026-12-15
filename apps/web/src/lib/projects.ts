/** Picking projects: search, a stable mark colour per project, and folders found on the computer grouped by where they live. */

type Named = { name: string; path: string };

/**
 * The projects that match what was typed, best first: a hit in the name beats a hit in the path, and an earlier hit beats
 * a later one; ties keep the original order. An empty query keeps the whole list as it is.
 */
export function searchProjects<T extends Named>(list: readonly T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...list];
  const scored: Array<{ item: T; score: number; index: number }> = [];
  list.forEach((item, index) => {
    const inName = item.name.toLowerCase().indexOf(q);
    const inPath = item.path.toLowerCase().indexOf(q);
    if (inName !== -1) scored.push({ item, score: inName, index });
    else if (inPath !== -1) scored.push({ item, score: 10_000 + inPath, index });
  });
  return scored.sort((a, b) => a.score - b.score || a.index - b.index).map((s) => s.item);
}

/** How many mark colours there are (`.pp-tone-0` … `.pp-tone-7` in the style sheet: no inline styles under the CSP). */
export const TONES = 8;
/** A colour (0 … TONES-1) from the project's name, the same every time, so a project keeps its colour on every screen and device. */
export function projectTone(name: string): number {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) % 9973;
  return h % TONES;
}

/** The folder that holds a path, and that folder's last part as a short label. */
export function parentOf(path: string): { dir: string; label: string } {
  const trimmed = path.replace(/[\\/]+$/, "");
  const cut = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const dir = cut > 0 ? trimmed.slice(0, cut) : trimmed.slice(0, cut + 1) || "/";
  const label = dir.split(/[\\/]/).filter(Boolean).pop() ?? dir;
  return { dir, label };
}

export type FolderGroup<T> = { dir: string; label: string; items: T[] };

/** Folders found on the computer, grouped by the folder that holds them, in the order they were first seen. */
export function groupByParent<T extends Named>(list: readonly T[]): FolderGroup<T>[] {
  const groups = new Map<string, FolderGroup<T>>();
  for (const item of list) {
    const { dir, label } = parentOf(item.path);
    let g = groups.get(dir);
    if (!g) groups.set(dir, (g = { dir, label, items: [] }));
    g.items.push(item);
  }
  return [...groups.values()];
}
