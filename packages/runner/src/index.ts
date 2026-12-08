export { git, gitStatus, GitError } from "./git.ts";
export { BRANCH_PREFIX, assertManagedBranch, branchFor, createWorktree, isInside, removeWorktree, toplevel, type CreatedWorktree, type RemovedWorktree } from "./worktree.ts";
export { copyIncluded, parseWorktreeInclude, type IncludeReport } from "./include.ts";
export { CONFIG_PATH, MAX_CONFIG_BYTES, ProjectConfig, ProjectConfigError, commitExists, parseProjectConfig, readProjectConfig, type ProjectConfig as ProjectConfigType } from "./project-config.ts";
