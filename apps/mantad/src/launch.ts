#!/usr/bin/env node
/**
 * The easy way in: `make start` installs and builds what is missing, starts the daemon (or uses the one already running),
 * and opens the browser already signed in; `make login` prints a sign-in link for this computer. Nothing here is a new
 * way to authenticate: the link carries the owner token in its #fragment, which the browser never sends to any server
 * and which the web app removes from the address bar at once. The daemon itself still never prints the token.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveMantaHome } from "@manta/contracts";
import { DEFAULT_PORT, WEB_DIR } from "./daemon.ts";

/** The address a started daemon says it listens on, from its first log line. */
export function parseListening(line: string): string | undefined {
  return /mantad listening on (https?:\/\/\S+)/.exec(line)?.[1];
}

/** A link that signs the browser in as the owner; the token is in the fragment, so no server ever sees it. */
export function loginLink(url: string, token: string): string {
  return `${url.replace(/\/+$/, "")}/sign-in#token=${encodeURIComponent(token.trim())}`;
}

/** The command that opens a URL in the default browser, per platform. */
export function openCommand(platform: NodeJS.Platform, url: string): [string, string[]] {
  if (platform === "darwin") return ["open", [url]];
  if (platform === "win32") return ["cmd", ["/c", "start", "", url]];
  return ["xdg-open", [url]];
}

function openBrowser(url: string): void {
  const [cmd, args] = openCommand(process.platform, url);
  try {
    spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
  } catch {
    // No browser to open (a server, say): the message below says what to do.
  }
}

const home = resolveMantaHome(process.env, homedir());
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..");

function readToken(): string | undefined {
  try {
    return readFileSync(join(home, "token"), "utf8").trim() || undefined;
  } catch {
    return undefined;
  }
}

async function alive(url: string): Promise<boolean> {
  try {
    return (await fetch(`${url}/health`, { signal: AbortSignal.timeout(1500) })).ok;
  } catch {
    return false;
  }
}

/** A pairing code for a phone, when the address a phone reaches Manta by is known (MANTA_PUBLIC_URL). */
async function phoneLine(url: string, token: string): Promise<string | undefined> {
  if (!process.env.MANTA_PUBLIC_URL) return undefined;
  try {
    const res = await fetch(`${url}/api/devices/pairing`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: "{}" });
    if (!res.ok) return undefined;
    const p = (await res.json()) as { code: string; link?: string };
    return `Phone: open ${p.link ?? process.env.MANTA_PUBLIC_URL} and type the code ${p.code} (it expires in a few minutes).`;
  } catch {
    return undefined;
  }
}

async function login(): Promise<void> {
  const port = process.env.MANTA_PORT ?? String(DEFAULT_PORT);
  const url = process.env.MANTA_URL ?? `http://127.0.0.1:${port}`;
  const token = readToken();
  if (!token) return void console.error(`No token yet in ${home}: start Manta first with \`make start\`.`);
  console.log(loginLink(url, token));
  console.log("Open that link in your browser on this computer: it signs you in. Do not share it; it is your token.");
}

async function start(): Promise<void> {
  if (!existsSync(join(root, "node_modules"))) {
    console.log("Installing dependencies (first time only)...");
    const installed = spawnSync("pnpm", ["install", "--frozen-lockfile"], { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
    if (installed.status !== 0) process.exit(installed.status ?? 1);
  }
  if (!existsSync(join(process.env.MANTA_WEB_DIR ?? WEB_DIR, "index.html"))) {
    console.log("Building the interface (first time, about a minute)...");
    const built = spawnSync("pnpm", ["web:build"], { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
    if (built.status !== 0) process.exit(built.status ?? 1);
  }
  const port = process.env.MANTA_PORT ?? String(DEFAULT_PORT);
  let url = process.env.MANTA_URL ?? `http://127.0.0.1:${port}`;
  let child: ChildProcess | undefined;
  if (await alive(url)) {
    console.log(`Manta is already running at ${url}.`);
  } else {
    child = spawn(process.execPath, [join(here, "main.ts")], { cwd: root, stdio: ["inherit", "pipe", "inherit"], env: process.env });
    const found = await new Promise<string | undefined>((resolve) => {
      let buf = "";
      child!.stdout!.on("data", (d: Buffer) => {
        process.stdout.write(d);
        buf += d.toString();
        const u = parseListening(buf);
        if (u) resolve(u);
      });
      child!.on("exit", () => resolve(undefined));
      setTimeout(() => resolve(undefined), 60_000).unref();
    });
    if (!found) return void process.exit(1);
    url = found;
  }
  const token = readToken();
  if (!token) return void console.error(`Manta started but ${join(home, "token")} is missing.`);
  openBrowser(loginLink(url, token));
  console.log(`\nManta is open in your browser (${url}). If it did not open, run \`make login\` for a link.`);
  const phone = await phoneLine(url, token);
  console.log(phone ?? "To use it from a phone, see docs/guides/phone.md.");
  if (child) {
    console.log("Press Ctrl+C to stop Manta.");
    for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => child!.kill(s));
    child.on("exit", (code) => process.exit(code ?? 0));
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const cmd = process.argv[2];
  if (cmd === "login") await login();
  else if (cmd === "start") await start();
  else console.error("usage: launch.ts start | login");
}
