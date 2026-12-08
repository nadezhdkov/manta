import { existsSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { git, gitStatus } from "./git.ts";

/**
 * A git worktree for one run's work. Every path and branch is checked here, never trusted from a caller: Manta
 * writes only `manta/*` branches, and only inside the directory it was given.
 */

export const BRANCH_PREFIX = "manta/";

const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** `manta/<run-id>/<slug>`: the branch a run's work lives on. Rejects anything that is not a plain slug. */
export function branchFor(runId: string, slug: string): string {
  if (!SLUG.test(slug)) throw new Error(`invalid branch slug "${slug}": lowercase letters, digits and dashes, up to 40`);
  if (!/^[A-Za-z0-9_-]+$/.test(runId)) throw new Error(`invalid run id "${runId}"`);
  return `${BRANCH_PREFIX}${runId}/${slug}`;
}

export function assertManagedBranch(branch: string): void {
  if (!branch.startsWith(BRANCH_PREFIX) || branch.includes("..") || /[\s~^:?*[\\]/.test(branch)) {
    throw new Error(`refusing to touch branch "${branch}": Manta only writes ${BRANCH_PREFIX}* branches`);
  }
}

/** Whether `child` is `parent` or inside it, comparing resolved real paths. */
export function isInside(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

export type CreatedWorktree = { path: string; branch: string; base_commit: string };

/**
 * Creates `branch` in a new worktree at `path`, from `startPoint` (a commit, branch or tag of the repository). The
 * path must be absolute, must not exist yet, and must not sit inside the repository's own checkout.
 */
export async function createWorktree(opts: { repo: string; path: string; branch: string; startPoint: string }): Promise<CreatedWorktree> {
  assertManagedBranch(opts.branch);
  if (!isAbsolute(opts.path)) throw new Error("worktree path must be absolute");
  const repo = await toplevel(opts.repo);
  if (isInside(repo, opts.path)) throw new Error("a worktree cannot sit inside the repository checkout");
  if (existsSync(opts.path)) throw new Error(`path already exists: ${opts.path}`);
  const resolved = await gitStatus(repo, ["rev-parse", "--verify", "--quiet", `${opts.startPoint}^{commit}`]);
  const base_commit = resolved.stdout.trim();
  if (resolved.code !== 0 || !base_commit) throw new Error(`unknown start point "${opts.startPoint}"`);
  if ((await gitStatus(repo, ["show-ref", "--verify", "--quiet", `refs/heads/${opts.branch}`])).code === 0) {
    throw new Error(`branch ${opts.branch} already exists`);
  }
  await git(repo, ["worktree", "add", "-b", opts.branch, opts.path, base_commit]);
  return { path: opts.path, branch: opts.branch, base_commit };
}

/** The repository's top-level directory, real path, or an error if `dir` is not inside a git checkout. */
export async function toplevel(dir: string): Promise<string> {
  const top = (await git(dir, ["rev-parse", "--show-toplevel"])).trim();
  return realpathSync(top);
}

export type RemovedWorktree = { removed: true; branch_deleted: boolean };

/**
 * Removes a worktree and, when git agrees it is merged, its branch. Refuses a worktree with uncommitted changes
 * unless `force`, because that work exists nowhere else.
 */
export async function removeWorktree(opts: { repo: string; path: string; force?: boolean }): Promise<RemovedWorktree> {
  const repo = await toplevel(opts.repo);
  if (!existsSync(opts.path)) throw new Error(`no worktree at ${opts.path}`);
  if (realpathSync(opts.path) === repo) throw new Error("refusing to remove the repository's main checkout");
  const listed = await git(repo, ["worktree", "list", "--porcelain"]);
  const entry = listed.split("\n\n").find((block) => block.split("\n").includes(`worktree ${realpathSync(opts.path)}`));
  if (!entry) throw new Error(`${opts.path} is not a worktree of ${repo}`);
  const branchLine = entry.split("\n").find((l) => l.startsWith("branch refs/heads/"));
  const branch = branchLine ? branchLine.slice("branch refs/heads/".length) : null;
  if (branch) assertManagedBranch(branch);

  if (!opts.force) {
    const dirty = (await git(opts.path, ["status", "--porcelain"])).trim();
    if (dirty) throw new Error(`worktree has uncommitted changes; commit them or pass force: ${dirty.split("\n").length} path(s)`);
  }
  await git(repo, ["worktree", "remove", ...(opts.force ? ["--force"] : []), opts.path]);
  let branch_deleted = false;
  if (branch) {
    // `-d` only deletes a branch git considers merged: unmerged commits stay, and the caller says so.
    branch_deleted = (await gitStatus(repo, ["branch", "-d", branch])).code === 0;
  }
  return { removed: true, branch_deleted };
}
