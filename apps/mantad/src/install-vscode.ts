import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { VSCODE_PIN } from "./vscode-pin.ts";

/** Where the daemon looks for the server: `<home>/vscode` unless MANTA_VSCODE_DIR says otherwise. */
export const vscodeBinary = (dir: string): string => join(dir, "bin", "openvscode-server");

/** The installed version (what `install` wrote), if there is one. */
export function installedVersion(dir: string): string | undefined {
  try {
    return readFileSync(join(dir, ".manta-pin"), "utf8").trim();
  } catch {
    return undefined;
  }
}

/**
 * Downloads the pinned OpenVSCode Server into `dir`: checks the SHA-256 of the tarball before anything is unpacked,
 * unpacks next to `dir` and swaps it in, so a failed install never leaves a half-written one behind.
 */
export async function installVscode(dir: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  if (process.platform !== VSCODE_PIN.platform || process.arch !== VSCODE_PIN.arch) {
    throw new Error(`the pinned build is ${VSCODE_PIN.platform}-${VSCODE_PIN.arch}; this is ${process.platform}-${process.arch}`);
  }
  if (installedVersion(dir) === `${VSCODE_PIN.version} ${VSCODE_PIN.sha256}` && existsSync(vscodeBinary(dir))) return;
  const work = `${dir}.installing`;
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true, mode: 0o700 });
  try {
    const tarball = join(work, VSCODE_PIN.file);
    const res = await fetchImpl(VSCODE_PIN.url);
    if (!res.ok || !res.body) throw new Error(`downloading ${VSCODE_PIN.url}: HTTP ${res.status}`);
    const hash = createHash("sha256");
    const counted = Readable.fromWeb(res.body as never);
    counted.on("data", (chunk: Buffer) => hash.update(chunk));
    await pipeline(counted, createWriteStream(tarball, { mode: 0o600 }));
    const got = hash.digest("hex");
    if (got !== VSCODE_PIN.sha256) throw new Error(`the download's SHA-256 is ${got}, not the pinned ${VSCODE_PIN.sha256}; nothing was unpacked`);
    const unpacked = join(work, "server");
    mkdirSync(unpacked, { mode: 0o700 });
    await run("tar", ["-xzf", tarball, "-C", unpacked, "--strip-components=1"]);
    if (!existsSync(vscodeBinary(unpacked))) throw new Error("the archive has no bin/openvscode-server");
    writeFileSync(join(unpacked, ".manta-pin"), `${VSCODE_PIN.version} ${VSCODE_PIN.sha256}\n`);
    rmSync(dir, { recursive: true, force: true });
    renameSync(unpacked, dir);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d: Buffer) => (err += d.toString()));
    child.once("error", reject);
    child.once("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}: ${err.trim()}`))));
  });
}

// `node apps/mantad/src/install-vscode.ts [dir]`
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const dir = process.argv[2] ?? process.env.MANTA_VSCODE_DIR ?? join(process.env.MANTA_HOME ?? join(process.env.HOME ?? ".", ".manta"), "vscode");
  installVscode(dir).then(
    () => console.log(`OpenVSCode Server ${VSCODE_PIN.version} is in ${dir}`),
    (err: unknown) => {
      console.error(`install-vscode: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    },
  );
}
