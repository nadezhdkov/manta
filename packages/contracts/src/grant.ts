// Ported from Navarch (packages/contracts/src/adapter.ts, MIT, same owner): the neutral description of what an agent may do.

/**
 * What an agent task may do, in neutral terms; each adapter translates it to its agent's own mechanism.
 */
export type ToolGrant = {
  /** Read and edit files inside the workspace. */
  editFiles: boolean;
  /** Shell commands the agent may run: exact commands, or prefixes ending in ` *`. */
  allowCommands: string[];
  /** Command prefixes that are always denied, even if an allow pattern matches. */
  denyCommands: string[];
  /** Paths outside the workspace that must stay unreadable (`~` = home directory). */
  denyPaths: string[];
  /** Outbound network access (web fetch/search, package downloads). */
  network: boolean;
};
