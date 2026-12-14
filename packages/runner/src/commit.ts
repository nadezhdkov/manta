import { git, gitStatus } from "./git.ts";
import { looksSecret } from "./files.ts";
import { assertManagedBranch } from "./worktree.ts";

export class CommitError extends Error {
  readonly code: "nothing_to_commit" | "secret_file" | "not_managed" | "bad_message";
  constructor(code: CommitError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export type Committed = { sha: string; branch: string; files: number; message: string };

/** The first line of a commit message, 72 characters at most, as a suggestion built from text (never run). */
export function suggestMessage(prompt: string): string {
  const line = prompt.split("\n").map((l) => l.trim()).find(Boolean) ?? "update";
  const clean = line.replace(/\s+/g, " ").slice(0, 66);
  return `feat: ${clean.charAt(0).toLowerCase()}${clean.slice(1)}`.replace(/[.\s]+$/, "");
}

/**
 * Commits everything in a Manta worktree on its own `manta/*` branch. Never another branch, never a file that looks like a
 * secret (the commit is refused and nothing is staged), and the owner's own git identity when they have one.
 */
export async function commitWorkspace(path: string, message: string): Promise<Committed> {
  const text = message.trim();
  if (!text || text.length > 2000 || text.includes("\0")) throw new CommitError("bad_message", "the message must be between 1 and 2000 characters");
  const branch = (await git(path, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
  try {
    assertManagedBranch(branch);
  } catch (err) {
    throw new CommitError("not_managed", err instanceof Error ? err.message : "not a manta/* branch");
  }
  const status = await git(path, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  const paths = status.split("\0").filter(Boolean).map((e) => e.slice(3).replace(/^.* -> /, ""));
  if (!paths.length) throw new CommitError("nothing_to_commit", "there is nothing to commit in this workspace");
  const secret = paths.find((p) => looksSecret(p.split("/").pop() ?? p));
  if (secret) throw new CommitError("secret_file", `${secret} looks like a secret; remove or ignore it first`);
  await git(path, ["add", "-A"]);
  const has = async (key: string): Promise<boolean> => (await gitStatus(path, ["config", key])).stdout.trim() !== "";
  const identity = (await has("user.name")) && (await has("user.email")) ? [] : ["-c", "user.name=Manta", "-c", "user.email=manta@localhost"];
  await git(path, [...identity, "commit", "-q", "-m", text]);
  const sha = (await git(path, ["rev-parse", "HEAD"])).trim();
  return { sha, branch, files: paths.length, message: text };
}
