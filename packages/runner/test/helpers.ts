import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const env = {
  ...process.env,
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

export function sh(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
}

export type Fixture = { root: string; repo: string; cleanup: () => void };

/** A fresh repository with one commit, a .gitignore and optional extra files. */
export function makeRepo(files: Record<string, string> = {}): Fixture {
  const root = mkdtempSync(join(tmpdir(), "manta-runner-"));
  const repo = join(root, "repo");
  mkdirSync(repo);
  sh(repo, ["init", "-q", "-b", "main"]);
  const all = { ".gitignore": ".env\nnode_modules/\nlocal/\n", "README.md": "hello\n", ...files };
  for (const [name, content] of Object.entries(all)) {
    const path = join(repo, name);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, content);
  }
  sh(repo, ["add", "-A"]);
  sh(repo, ["commit", "-q", "-m", "init"]);
  return { root, repo, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
