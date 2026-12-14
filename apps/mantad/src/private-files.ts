import { chmodSync, existsSync, statSync } from "node:fs";

/**
 * Takes group and other permissions away from a path that holds private data (Manta's home: the token, the event log with
 * prompts and summaries). It only ever removes bits, never adds them, so a stricter mode stays as it is. `mkdirSync(..., { mode })`
 * does not change a folder that already exists, and SQLite makes its files with the process umask (usually 0644), so this is
 * what makes the 0700 of a new home true for an old one too. Returns the old mode when it changed something, else undefined.
 * Not for Windows, where these bits mean nothing.
 */
export function tightenPrivate(path: string): number | undefined {
  if (process.platform === "win32" || !existsSync(path)) return undefined;
  const before = statSync(path).mode & 0o777;
  if ((before & 0o077) === 0) return undefined;
  chmodSync(path, before & 0o700);
  return before;
}
