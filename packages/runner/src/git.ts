import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export class GitError extends Error {
  readonly args: readonly string[];
  readonly stderr: string;
  constructor(message: string, args: readonly string[], stderr: string) {
    super(message);
    this.name = "GitError";
    this.args = args;
    this.stderr = stderr;
  }
}

/**
 * Runs git with an argument list (never a shell), no prompts and no optional locks, so a Manta read never takes the
 * index lock an agent or the user may need.
 */
export async function git(cwd: string, args: readonly string[]): Promise<string> {
  try {
    const { stdout } = await run("git", [...args], {
      cwd,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
      maxBuffer: 64 * 1024 * 1024,
    });
    return stdout;
  } catch (err) {
    const e = err as { stderr?: string; message: string };
    const stderr = (e.stderr ?? "").trim();
    throw new GitError(`git ${args[0]} failed${stderr ? `: ${stderr}` : ""}`, args, stderr);
  }
}

/** Like `git`, but a non-zero exit is an answer, not an error. */
export async function gitStatus(cwd: string, args: readonly string[]): Promise<{ code: number; stdout: string }> {
  try {
    return { code: 0, stdout: await git(cwd, args) };
  } catch (err) {
    if (err instanceof GitError) return { code: 1, stdout: "" };
    throw err;
  }
}
