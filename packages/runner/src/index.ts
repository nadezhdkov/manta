export { git, gitStatus, GitError } from "./git.ts";
export { BRANCH_PREFIX, assertManagedBranch, branchFor, createWorktree, isInside, removeWorktree, toplevel, type CreatedWorktree, type RemovedWorktree } from "./worktree.ts";
export { copyIncluded, parseWorktreeInclude, type IncludeReport } from "./include.ts";
export { CONFIG_PATH, MAX_CONFIG_BYTES, ProjectConfig, ProjectConfigError, commitExists, parseProjectConfig, readProjectConfig, type ProjectConfig as ProjectConfigType } from "./project-config.ts";
export { DEFAULT_SETUP_TIMEOUT_MS, MAX_OUTPUT_BYTES, runSetup, type SetupOptions, type SetupResult, type SetupStatus, type SetupStep } from "./setup.ts";
export { PASSTHROUGH_ENV, commandArgv, minimalEnv, redactedTail, runCommand, type CommandOptions, type CommandResult } from "./command.ts";
export { changedFiles } from "./changes.ts";
export { MAX_FILES, MAX_LINES_PER_FILE, parseUnifiedDiff, workspaceDiff, type DiffHunk, type DiffLine, type FileDiff, type WorkspaceDiff } from "./diff.ts";
export { FileError, MAX_EDIT_BYTES, MAX_LIST_ENTRIES, MAX_READ_BYTES, cleanPath, listDir, looksSecret, readText, writeText, type Entry, type FileErrorCode, type FileText, type Listing } from "./files.ts";
