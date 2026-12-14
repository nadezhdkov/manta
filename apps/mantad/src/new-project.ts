/**
 * Starting a project from nothing: a new folder under a parent (by default the owner's projects folder), `git init`, and one
 * empty commit so worktrees can branch from it. Only inside the home folder, only a plain folder name, never an existing path.
 */
import { existsSync } from "node:fs";
import { mkdir, realpath } from "node:fs/promises";
import { isAbsolute, join, resolve, sep } from "node:path";
import { git } from "@manta/runner";

export class NewProjectError extends Error {
  readonly code: "invalid_name" | "invalid_path" | "outside_home" | "exists";
  constructor(code: NewProjectError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

/** A single folder name: letters, digits, dot, dash, underscore; not hidden; no path parts. */
export const PROJECT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** `MANTA_PROJECTS_DIR`, else the first usual projects folder that exists, else `~/Documents/projects` (made on first use). */
export function defaultProjectsDir(home: string, env: Record<string, string | undefined> = process.env): string {
  const fromEnv = env.MANTA_PROJECTS_DIR;
  if (fromEnv && isAbsolute(fromEnv)) return resolve(fromEnv);
  for (const rel of ["Documents/projects", "projects", "Projects", "code", "dev"]) if (existsSync(join(home, rel))) return join(home, rel);
  return join(home, "Documents", "projects");
}

export async function createProjectFolder(home: string, name: string, parent: string): Promise<string> {
  if (!PROJECT_NAME.test(name) || name.includes("..")) throw new NewProjectError("invalid_name", "use letters, digits, dots, dashes and underscores (no spaces, not starting with a dot)");
  if (!isAbsolute(parent) || parent.includes("\0")) throw new NewProjectError("invalid_path", "the folder must be an absolute path");
  const realHome = await realpath(home);
  await mkdir(parent, { recursive: true }).catch(() => undefined);
  let realParent: string;
  try {
    realParent = await realpath(parent);
  } catch {
    throw new NewProjectError("invalid_path", "that folder does not exist and could not be made");
  }
  if (realParent !== realHome && !realParent.startsWith(realHome + sep)) throw new NewProjectError("outside_home", "new projects are made inside your home folder");
  const dir = join(realParent, name);
  if (existsSync(dir)) throw new NewProjectError("exists", `${dir} already exists`);
  await mkdir(dir);
  await git(dir, ["init", "-q", "-b", "main"]);
  // Use the owner's own git identity when there is one; otherwise a neutral one, only for this first commit.
  const has = async (key: string): Promise<boolean> => (await git(dir, ["config", key]).catch(() => "")).trim() !== "";
  const identity = (await has("user.name")) && (await has("user.email")) ? [] : ["-c", "user.name=Manta", "-c", "user.email=manta@localhost"];
  await git(dir, [...identity, "commit", "-q", "--allow-empty", "-m", "chore: start the project"]);
  return dir;
}
