#!/usr/bin/env node
/**
 * Stages what the installer bundles next to the app (run by `make desktop-build`):
 *   src-tauri/resources/daemon/apps/mantad   the daemon with its production dependencies (flat node_modules, no symlinks)
 *   src-tauri/resources/daemon/apps/web/dist the web UI
 *   src-tauri/resources/daemon/flows         the Flows (the daemon reads them from <root>/flows)
 *   src-tauri/binaries/manta-node-<triple>   the Node binary that runs it (a sidecar, installed beside the app as `manta-node`)
 *
 * Why the type-stripping step: Node runs the daemon's TypeScript directly, but refuses to strip types from files under
 * `node_modules`, and a deployed daemon has the workspace packages (@manta/*) there. So those packages are converted to
 * plain JavaScript here (types stripped with Node's own `module.stripTypeScriptTypes`, `.ts` renamed `.js`, import
 * specifiers and package.json exports rewritten). The daemon's own files stay TypeScript.
 *
 * Node: this copies the Node that runs this script, so the bundle matches the machine it was built on. A release build
 * for another OS or CPU must run on that OS (CI per OS) or point MANTA_NODE_BINARY at an official Node 24+ for that target.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..", "..");
const tauri = join(here, "..", "src-tauri");
const out = join(tauri, "resources", "daemon");

/** `import x from "./a.ts"`, `export * from "../b.ts"`, `import("./c.ts")`, `import "./d.ts"` → `.js`. */
export function rewriteSpecifiers(code) {
  return code.replace(/(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])(\.{1,2}\/[^"'\n]*?)\.ts\2/g, "$1$2$3.js$2");
}

function walk(dir, visit) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (name === "node_modules") continue;
    statSync(p).isDirectory() ? walk(p, visit) : visit(p);
  }
}

/** Converts one workspace package that was deployed under node_modules from TypeScript to JavaScript, in place. */
export function convertPackage(dir) {
  walk(dir, (file) => {
    if (!file.endsWith(".ts") || file.endsWith(".d.ts")) return;
    const js = rewriteSpecifiers(stripTypeScriptTypes(readFileSync(file, "utf8")));
    writeFileSync(file.slice(0, -3) + ".js", js);
    rmSync(file);
  });
  const pkgFile = join(dir, "package.json");
  writeFileSync(pkgFile, readFileSync(pkgFile, "utf8").replace(/\.ts"/g, '.js"'));
}

function hostTriple() {
  return /host: (\S+)/.exec(execFileSync("rustc", ["-vV"], { encoding: "utf8" }))?.[1];
}

function main() {
  if (!existsSync(join(root, "apps/web/dist/index.html"))) throw new Error("build the web UI first (make web-build)");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, "apps"), { recursive: true });
  // On Windows pnpm is `pnpm.cmd`, which Node only runs through a shell: quote what has spaces.
  const win = process.platform === "win32";
  const arg = (a) => (win && /[\s&|<>^"]/.test(a) ? `"${a.replaceAll('"', '\\"')}"` : a);
  execFileSync("pnpm", ["--config.node-linker=hoisted", "deploy", "--prod", "--filter", "@manta/mantad", join(out, "apps/mantad")].map(arg), { cwd: root, stdio: "inherit", shell: win });
  const mantad = join(out, "apps/mantad");
  for (const junk of ["test", "vitest.config.ts", "pnpm-lock.yaml", "pnpm-workspace.yaml"]) rmSync(join(mantad, junk), { recursive: true, force: true });
  const scoped = join(mantad, "node_modules/@manta");
  for (const name of readdirSync(scoped)) convertPackage(join(scoped, name));
  cpSync(join(root, "apps/web/dist"), join(out, "apps/web/dist"), { recursive: true });
  cpSync(join(root, "flows"), join(out, "flows"), { recursive: true }); // the daemon reads <root>/flows next to apps/

  const triple = hostTriple();
  const node = process.env.MANTA_NODE_BINARY ?? process.execPath;
  const bin = join(tauri, "binaries");
  mkdirSync(bin, { recursive: true });
  const target = join(bin, `manta-node-${triple}${process.platform === "win32" ? ".exe" : ""}`);
  copyFileSync(node, target);
  chmodSync(target, 0o755);
  console.log(`staged the daemon in ${out} and Node (${node}) as ${target}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
