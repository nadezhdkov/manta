/**
 * First-run helpers for the Welcome screen: look at folders below the owner's home (to pick a first project without typing a
 * path) and find git repositories in the usual places. Read-only: nothing is created, changed or run. A symlink is never
 * followed, a path outside the home is refused, hidden folders are left out (a `.git` inside a folder only marks it as a repo).
 */
import { lstat, readdir, realpath } from "node:fs/promises";
import { basename, isAbsolute, join, resolve, sep } from "node:path";

export class BrowseError extends Error {
  readonly code: "invalid_path" | "outside_home" | "not_found";
  constructor(code: BrowseError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export type DirEntry = { name: string; path: string; repo: boolean };
export type DirListing = { path: string; parent: string | null; entries: DirEntry[]; truncated: boolean };
export type RepoSuggestion = { name: string; path: string };

export const MAX_DIR_ENTRIES = 300;
export const MAX_SUGGESTIONS = 30;
/** Where people usually keep code, below the home. */
export const COMMON_ROOTS = ["Documents", "code", "projects", "Projects", "dev", "src", "repos", "workspace"] as const;
const SKIP = new Set(["node_modules", "dist", "build", "target", "vendor"]);

const isDir = async (path: string): Promise<boolean> => {
  try {
    return (await lstat(path)).isDirectory(); // lstat: a symlink to a directory is not a directory here
  } catch {
    return false;
  }
};
const isRepo = (path: string): Promise<boolean> => lstat(join(path, ".git")).then(() => true, () => false);
const inside = (home: string, path: string): boolean => path === home || path.startsWith(home + sep);

/** The folders one level below `requested` (default: the home), as the Welcome screen's picker shows them. */
export async function listDirectory(userHome: string, requested?: string): Promise<DirListing> {
  const home = await realpath(userHome);
  if (requested !== undefined && (!isAbsolute(requested) || requested.includes("\0"))) throw new BrowseError("invalid_path", "the path must be absolute");
  let path: string;
  try {
    path = await realpath(requested === undefined ? home : resolve(requested));
  } catch {
    throw new BrowseError("not_found", "that folder does not exist");
  }
  if (!inside(home, path)) throw new BrowseError("outside_home", "only folders inside your home folder can be browsed");
  if (!(await isDir(path))) throw new BrowseError("not_found", "that is not a folder");
  const names = (await readdir(path, { withFileTypes: true })).filter((d) => d.isDirectory() && !d.name.startsWith(".")).map((d) => d.name).sort((a, b) => a.localeCompare(b));
  const truncated = names.length > MAX_DIR_ENTRIES;
  const entries: DirEntry[] = [];
  for (const name of names.slice(0, MAX_DIR_ENTRIES)) {
    const full = join(path, name);
    entries.push({ name, path: full, repo: await isRepo(full) });
  }
  return { path, parent: path === home ? null : resolve(path, ".."), entries, truncated };
}

/** Git repositories in the common places, two levels deep at most, within `timeoutMs`. */
export async function suggestRepos(userHome: string, opts: { timeoutMs?: number; max?: number; roots?: readonly string[] } = {}): Promise<RepoSuggestion[]> {
  const home = await realpath(userHome);
  const deadline = Date.now() + (opts.timeoutMs ?? 1500);
  const max = opts.max ?? MAX_SUGGESTIONS;
  const found: RepoSuggestion[] = [];
  const children = async (dir: string): Promise<string[]> => {
    try {
      return (await readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory() && !d.name.startsWith(".") && !SKIP.has(d.name)).map((d) => join(dir, d.name)).sort();
    } catch {
      return [];
    }
  };
  const visit = async (dir: string, depth: number): Promise<void> => {
    for (const child of await children(dir)) {
      if (found.length >= max || Date.now() > deadline) return;
      if (await isRepo(child)) found.push({ name: basename(child), path: child });
      else if (depth < 2) await visit(child, depth + 1);
    }
  };
  for (const root of opts.roots ?? COMMON_ROOTS) {
    const dir = join(home, root);
    if (found.length >= max || Date.now() > deadline) break;
    if (!(await isDir(dir))) continue;
    if (await isRepo(dir)) found.push({ name: basename(dir), path: dir });
    else await visit(dir, 1);
  }
  return found;
}
