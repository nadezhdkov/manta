import { git } from "./git.ts";

/**
 * Every path a workspace changed since `baseCommit`: committed, staged, unstaged and untracked (not ignored) files,
 * sorted and without duplicates. Paths are relative to the worktree root, as git prints them (`-z`, so odd names are
 * safe).
 */
export async function changedFiles(cwd: string, baseCommit: string): Promise<string[]> {
  const split = (out: string) => out.split("\0").filter(Boolean);
  const tracked = split(await git(cwd, ["diff", "--name-only", "-z", "--no-renames", baseCommit, "--"]));
  const untracked = split(await git(cwd, ["ls-files", "--others", "--exclude-standard", "-z"]));
  return [...new Set([...tracked, ...untracked])].sort();
}
