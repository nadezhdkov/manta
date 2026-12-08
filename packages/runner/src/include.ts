import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, statSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { git, gitStatus } from "./git.ts";

/**
 * `.worktreeinclude` (an idea from Orca): gitignored files a new worktree needs, copied rather than shared, so each
 * worktree owns its copy (typically `.env`). It is read at the run's base commit, never from the working tree, and
 * only literal paths are accepted: globs and negations are reported and skipped.
 */

export type IncludeReport = {
  copied: string[];
  skipped: { path: string; reason: string }[];
};

/** The paths listed in a `.worktreeinclude` text (blank lines and `#` comments dropped). */
export function parseWorktreeInclude(text: string): string[] {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#"));
}

function unsafe(path: string): string | null {
  if (/[*?[\]!]/.test(path)) return "globs and negations are not supported; list a literal path";
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) return "absolute paths are not allowed";
  const n = normalize(path);
  if (n === ".." || n.startsWith("../") || n === "." || n === "") return "the path must stay inside the repository";
  if (n === ".git" || n.startsWith(".git/")) return "git's own directory is never copied";
  return null;
}

/**
 * Copies the listed ignored paths from the repository's checkout into the new worktree. A path is copied only when
 * it exists and is gitignored. `git check-ignore` never reports a tracked file as ignored, so a committed file cannot be
 * overwritten by a copy.
 */
export async function copyIncluded(opts: { repo: string; worktree: string; baseCommit: string }): Promise<IncludeReport> {
  const report: IncludeReport = { copied: [], skipped: [] };
  const listing = await gitStatus(opts.repo, ["show", `${opts.baseCommit}:.worktreeinclude`]);
  if (listing.code !== 0) return report;
  const text = listing.stdout;
  for (const path of parseWorktreeInclude(text)) {
    const why = unsafe(path);
    if (why) {
      report.skipped.push({ path, reason: why });
      continue;
    }
    const source = join(opts.repo, path);
    if (!existsSync(source)) {
      report.skipped.push({ path, reason: "does not exist in the checkout" });
      continue;
    }
    if ((await gitStatus(opts.repo, ["check-ignore", "-q", "--", path])).code !== 0) {
      report.skipped.push({ path, reason: "is not gitignored" });
      continue;
    }
    const target = join(opts.worktree, path);
    if (existsSync(target)) {
      report.skipped.push({ path, reason: "already exists in the worktree" });
      continue;
    }
    mkdirSync(dirname(target), { recursive: true });
    if (lstatSync(source).isDirectory()) cpSync(source, target, { recursive: true, errorOnExist: true, verbatimSymlinks: true });
    else if (statSync(source).isFile()) copyFileSync(source, target);
    else {
      report.skipped.push({ path, reason: "is neither a file nor a directory" });
      continue;
    }
    report.copied.push(path);
  }
  return report;
}
