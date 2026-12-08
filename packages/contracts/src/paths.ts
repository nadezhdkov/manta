import { isAbsolute, join, resolve } from "node:path";

/** Where the daemon keeps its state (docs/architecture/overview.md, "Runtime layout"). */
export function resolveMantaHome(env: Readonly<Record<string, string | undefined>>, userHome: string): string {
  const override = env.MANTA_HOME?.trim();
  if (override) {
    if (!isAbsolute(override)) throw new Error(`MANTA_HOME must be an absolute path, got "${override}"`);
    return resolve(override);
  }
  return join(userHome, ".manta");
}

export interface RuntimePaths {
  home: string;
  config: string;
  database: string;
  worktrees: string;
  repos: string;
  code: string;
}

export function runtimePaths(home: string): RuntimePaths {
  return {
    home,
    config: join(home, "config.yaml"),
    database: join(home, "manta.db"),
    worktrees: join(home, "worktrees"),
    repos: join(home, "repos"),
    code: join(home, "code"),
  };
}
