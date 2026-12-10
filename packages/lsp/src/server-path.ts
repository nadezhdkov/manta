import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Where the TypeScript language server is: the native `typescript` package (7.x) ships its own executable, one per OS and
 * architecture, and speaks the language server protocol with `--lsp --stdio`. Found through the package's own helper, so the
 * platform package is picked the way the package itself picks it. Null when the package is not installed.
 */
export async function findServer(): Promise<string | null> {
  try {
    const pkg = createRequire(import.meta.url).resolve("typescript/package.json");
    const helper = join(dirname(pkg), "lib", "getExePath.js");
    if (!existsSync(helper)) return null;
    const mod = (await import(pathToFileURL(helper).href)) as { default?: () => string };
    const exe = mod.default?.();
    return exe && existsSync(exe) ? exe : null;
  } catch {
    return null;
  }
}
