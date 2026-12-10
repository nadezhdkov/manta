import type { FileText } from "../api/types.ts";

/** One open file. `saved` is the text on disk as we last knew it (`version` identifies those bytes); `text` is what is in the editor. */
export type Tab = {
  path: string;
  text: string;
  saved: string;
  version: string;
  /** The file was longer than the editor reads: it is shown, never saved. */
  truncated: boolean;
  /** The workspace's holder when the file was read: an agent's workspace is not edited here. */
  holder: "agent" | "human";
};

export const isDirty = (t: Tab): boolean => t.text !== t.saved;
export const baseName = (path: string): string => path.split("/").pop() ?? path;

export function tabFrom(file: FileText & { holder?: "agent" | "human" }): Tab {
  return { path: file.path, text: file.text, saved: file.text, version: file.version, truncated: file.truncated, holder: file.holder ?? "human" };
}

/** Opens a tab (or keeps the one already open) and returns the new list. */
export function openTab(tabs: Tab[], tab: Tab): Tab[] {
  return tabs.some((t) => t.path === tab.path) ? tabs : [...tabs, tab];
}

/** Closes a tab; says which path to show next (the neighbour on the left, else on the right), or null. */
export function closeTab(tabs: Tab[], path: string, current: string | null): { tabs: Tab[]; current: string | null } {
  const i = tabs.findIndex((t) => t.path === path);
  if (i < 0) return { tabs, current };
  const rest = tabs.filter((t) => t.path !== path);
  if (current !== path) return { tabs: rest, current };
  return { tabs: rest, current: (rest[i - 1] ?? rest[i] ?? null)?.path ?? null };
}

/** Names of tabs that need telling apart: two `index.ts` show their folder. */
export function labels(tabs: Tab[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const t of tabs) {
    const name = baseName(t.path);
    const clash = tabs.some((o) => o.path !== t.path && baseName(o.path) === name);
    const parent = t.path.split("/").slice(-2, -1)[0];
    out.set(t.path, clash && parent ? `${name} · ${parent}` : name);
  }
  return out;
}

/** What a failed save means for the person. */
export function saveProblem(code: string | undefined, message: string): string {
  if (code === "changed") return "This file changed on disk since you opened it. Reload it (your edits stay in the tab until you do) or copy them out first.";
  if (code === "not_held") return "An agent holds this workspace. Take the run over from the agents panel before editing.";
  if (code === "too_large") return "This file is too large to save from here (the limit is 256 KiB).";
  return message;
}

const under = (path: string, root: string): boolean => path === root || path.startsWith(`${root}/`);

/** After `from` was moved to `to` (a file or a folder): the tabs inside it follow, keeping their text and unsaved changes. */
export function moveTabs(tabs: Tab[], from: string, to: string, current: string | null): { tabs: Tab[]; current: string | null } {
  const move = (p: string): string => (under(p, from) ? to + p.slice(from.length) : p);
  return { tabs: tabs.map((t) => (under(t.path, from) ? { ...t, path: move(t.path) } : t)), current: current ? move(current) : null };
}

/** After `path` (a file or a folder) was deleted: its tabs are closed; says which one to show next. */
export function dropTabs(tabs: Tab[], path: string, current: string | null): { tabs: Tab[]; current: string | null } {
  let state = { tabs, current };
  for (const t of tabs) if (under(t.path, path)) state = closeTab(state.tabs, t.path, state.current);
  return state;
}
