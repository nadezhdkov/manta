import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { git, gitStatus } from "./git.ts";
import { assertManagedBranch } from "./worktree.ts";

const run = promisify(execFile);

export class PullRequestError extends Error {
  readonly code: "not_managed" | "uncommitted" | "no_commits" | "push_failed" | "pr_failed" | "no_gh";
  constructor(code: PullRequestError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export type OpenedPr = { url: string; branch: string; pushed: boolean };

/** The last line of a command's error output, with anything that looks like a credential in a URL removed. */
const reason = (e: unknown): string => {
  const x = e as { stderr?: string; message?: string };
  const last = (x.stderr || x.message || "failed").trim().split("\n").filter(Boolean).pop() ?? "failed";
  return last.replace(/(https?:\/\/)[^@\s/]+@/g, "$1").slice(0, 300);
};

/**
 * Pushes a Manta worktree's own `manta/*` branch and opens a **draft** pull request for it with the owner's `gh` (whose
 * login lives in the OS keyring: Manta never holds a GitHub token). Never merges, never marks it ready, never pushes another
 * branch. The title and body are the owner's text, passed as arguments, never through a shell.
 */
export async function openDraftPr(path: string, opts: { title: string; body: string; gh?: string }): Promise<OpenedPr> {
  const branch = (await git(path, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
  try {
    assertManagedBranch(branch);
  } catch (err) {
    throw new PullRequestError("not_managed", err instanceof Error ? err.message : "not a manta/* branch");
  }
  if ((await git(path, ["status", "--porcelain"])).trim()) throw new PullRequestError("uncommitted", "commit the changes first: there are uncommitted files in this workspace");
  // Nothing to propose when the branch has no commit that no remote branch has (a branch already pushed is fine: `gh` says if a PR exists).
  const onlyHere = (await gitStatus(path, ["rev-list", "--count", "HEAD", "--not", "--remotes"])).stdout.trim();
  const pushedAlready = (await gitStatus(path, ["rev-parse", "--verify", "-q", `refs/remotes/origin/${branch}`])).code === 0;
  if (onlyHere === "0" && !pushedAlready) throw new PullRequestError("no_commits", "there is nothing to open a pull request for: no commit on this branch");
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" };
  try {
    await run("git", ["push", "-u", "origin", `${branch}:${branch}`], { cwd: path, env, timeout: 120_000 });
  } catch (err) {
    throw new PullRequestError("push_failed", `git push failed: ${reason(err)}`);
  }
  try {
    const { stdout } = await run(opts.gh ?? "gh", ["pr", "create", "--draft", "--head", branch, "--title", opts.title, "--body", `${opts.body}\n\n_Opened as a draft by Manta. Nothing merges on its own._`], { cwd: path, env, timeout: 60_000 });
    const url = stdout.split("\n").map((l) => l.trim()).find((l) => /^https:\/\/\S+\/pull\/\d+$/.test(l));
    if (!url) throw new Error("gh did not print the pull request address");
    return { url, branch, pushed: true };
  } catch (err) {
    if ((err as { code?: string }).code === "ENOENT") throw new PullRequestError("no_gh", "the GitHub CLI (gh) is not installed or not on the daemon's PATH");
    throw new PullRequestError("pr_failed", `gh pr create failed: ${reason(err)}`);
  }
}
