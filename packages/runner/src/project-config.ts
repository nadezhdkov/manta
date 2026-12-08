import { parse } from "yaml";
import { z } from "zod";
import { gitStatus } from "./git.ts";

/**
 * `.manta/project.yaml`: what a repository asks of Manta (autonomy, setup, checks, command allowlist, protected paths).
 * It is read at the run's base commit, never from a working tree an agent may have changed. Unknown keys are an error,
 * so a typo cannot silently disable a check. Same keys as Navarch's `.navarch/project.yaml`.
 */

export const CONFIG_PATH = ".manta/project.yaml";
/** Files over this size are refused before parsing. */
export const MAX_CONFIG_BYTES = 64 * 1024;

const VerifyCheck = z
  .object({
    name: z.string().min(1),
    run: z.string().min(1),
    required: z.boolean().default(true),
  })
  .strict();

export const ProjectConfig = z
  .object({
    /** 0 observe, 1 analyse, 2 edit and verify, 3 open draft PRs without asking, 4 reserved. */
    autonomy_level: z.number().int().min(0).max(3).optional(),
    setup: z.array(z.string().min(1)).default([]),
    verify: z.array(VerifyCheck).default([]),
    allowlist: z.array(z.string().min(1)).default([]),
    protected_paths: z.array(z.string().min(1)).default([]),
  })
  .strict();
export type ProjectConfig = z.infer<typeof ProjectConfig>;

export class ProjectConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectConfigError";
  }
}

/** Parses the text of `.manta/project.yaml`. Throws `ProjectConfigError` with the first problem found. */
export function parseProjectConfig(text: string): ProjectConfig {
  if (Buffer.byteLength(text, "utf8") > MAX_CONFIG_BYTES) throw new ProjectConfigError(`${CONFIG_PATH} is larger than ${MAX_CONFIG_BYTES} bytes`);
  let raw: unknown;
  try {
    // `maxAliasCount` stops "billion laughs" style alias expansion; duplicate keys are an error.
    raw = parse(text, { maxAliasCount: 50, uniqueKeys: true });
  } catch (err) {
    throw new ProjectConfigError(`${CONFIG_PATH} is not valid YAML: ${(err as Error).message}`);
  }
  if (raw === null || raw === undefined) return ProjectConfig.parse({});
  const result = ProjectConfig.safeParse(raw);
  if (!result.success) {
    const issue = result.error.issues[0]!;
    const where = issue.path.length ? issue.path.join(".") : "(root)";
    throw new ProjectConfigError(`${CONFIG_PATH}: ${where}: ${issue.message}`);
  }
  return result.data;
}

/**
 * The project's configuration at `commit`. A repository with no `.manta/project.yaml` gets the defaults; an invalid one
 * is an error, so the run does not start with settings nobody meant.
 */
export async function readProjectConfig(repo: string, commit: string): Promise<ProjectConfig> {
  const shown = await gitStatus(repo, ["show", `${commit}:${CONFIG_PATH}`]);
  if (shown.code !== 0) return parseProjectConfig("");
  return parseProjectConfig(shown.stdout);
}

/** Exposed so a caller can check the commit exists before reading it. */
export async function commitExists(repo: string, commit: string): Promise<boolean> {
  return (await gitStatus(repo, ["cat-file", "-e", `${commit}^{commit}`])).code === 0;
}

