#!/usr/bin/env node
import { resolveMantaHome } from "@manta/contracts";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { DEFAULT_PORT, Daemon, WEB_DIR, parsePublicUrl } from "./daemon.ts";
import { findNginx } from "./nginx.ts";
import { parentPidFrom, watchParent } from "./parent-watch.ts";

const home = resolveMantaHome(process.env, homedir());
const port = process.env.MANTA_PORT ? Number(process.env.MANTA_PORT) : DEFAULT_PORT;
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`MANTA_PORT must be a port number, got "${process.env.MANTA_PORT}"`);

// MANTA_NGINX: auto (default) puts nginx in front when it is installed; on requires it; off serves directly.
const mode = process.env.MANTA_NGINX ?? "auto";
if (!["auto", "on", "off"].includes(mode)) throw new Error(`MANTA_NGINX must be auto, on or off, got "${mode}"`);
const nginx = mode === "off" ? undefined : (process.env.MANTA_NGINX_BIN || findNginx());
if (mode === "on" && !nginx) throw new Error("MANTA_NGINX=on but nginx was not found on PATH (set MANTA_NGINX_BIN to its path)");
if (mode === "auto" && !nginx) console.warn("mantad: nginx not found; serving directly on 127.0.0.1 (the daemon rate-limits and checks the token itself)");
// MANTA_PUBLIC_URL: the address a phone reaches Manta by; pairing links and the QR code on the Devices screen use it.
const publicUrl = process.env.MANTA_PUBLIC_URL ? parsePublicUrl(process.env.MANTA_PUBLIC_URL) : undefined;
const hosts = (process.env.MANTA_HOSTS ?? "").split(",").map((h) => h.trim()).filter(Boolean);
// Its name is allowed as a Host too: needing it in MANTA_HOSTS as well would be the same setting twice.
if (publicUrl && !hosts.includes(new URL(publicUrl).hostname)) hosts.push(new URL(publicUrl).hostname);

// The web UI is served by nginx when there is one, and by the daemon itself when there is not; run `make web-build` first.
const webRoot = process.env.MANTA_WEB_DIR ?? WEB_DIR;
const hasUi = existsSync(`${webRoot}/index.html`);
if (nginx && !hasUi) console.warn(`mantad: no web UI at ${webRoot} (run \`make web-build\`); the API still works`);
if (!nginx && !hasUi) console.warn(`mantad: no web UI at ${webRoot} (run \`make web-build\`); the API still works`);

// The code editor: OpenVSCode Server installed by `make vscode-install` (default <home>/vscode), stopped after
// MANTA_VSCODE_IDLE_MINUTES (default 30) with nothing open.
const idleMinutes = process.env.MANTA_VSCODE_IDLE_MINUTES ? Number(process.env.MANTA_VSCODE_IDLE_MINUTES) : 30;
if (!Number.isFinite(idleMinutes) || idleMinutes < 1) throw new Error(`MANTA_VSCODE_IDLE_MINUTES must be a number of minutes, at least 1, got "${process.env.MANTA_VSCODE_IDLE_MINUTES}"`);
// MANTA_EDITOR_KEYMAP: intellij (default) gives the editor an IntelliJ-like feel and shortcuts; vscode leaves it alone.
const keymap = process.env.MANTA_EDITOR_KEYMAP ?? "intellij";
if (keymap !== "intellij" && keymap !== "vscode") throw new Error(`MANTA_EDITOR_KEYMAP must be intellij or vscode, got "${keymap}"`);
const code = { idleMs: idleMinutes * 60_000, keymap, ...(process.env.MANTA_VSCODE_DIR ? { serverDir: process.env.MANTA_VSCODE_DIR } : {}) } as const;

// MANTA_HTTPS=1: the owner reaches Manta through `tailscale serve` (HTTPS). Cookies are then marked Secure.
const https = process.env.MANTA_HTTPS === "1";
if (process.env.MANTA_HTTPS !== undefined && !["0", "1"].includes(process.env.MANTA_HTTPS)) throw new Error(`MANTA_HTTPS must be 1 or 0, got "${process.env.MANTA_HTTPS}"`);

// MANTA_TAILSCALE_BIN: the tailscale program to look at (default: `tailscale` on PATH); MANTA_TAILSCALE=off: do not look.
const tailscale = process.env.MANTA_TAILSCALE === "off" ? { off: true } : process.env.MANTA_TAILSCALE_BIN ? { bin: process.env.MANTA_TAILSCALE_BIN } : {};

const daemon = new Daemon({ home, port, code, https, hosts, tailscale, ...(publicUrl ? { publicUrl } : {}), ...(nginx ? { edge: { nginx, hosts, ...(hasUi ? { webRoot } : {}) } } : hasUi ? { webRoot } : {}) });
await daemon.start();
if (!daemon.code.installed) console.warn(`mantad: the code editor is not installed at ${daemon.code.serverDir} (run \`MANTA_VSCODE_DIR=${daemon.code.serverDir} make vscode-install\`); everything else works`);
// The token is never printed; it is in <home>/token (mode 0600).
console.log(`mantad listening on ${daemon.url}${nginx ? ` behind nginx (${nginx})` : ""} (home ${home}, token in ${daemon.paths.home}/token)`);

let stopping = false;
const shutdown = (why: string): void => {
  if (stopping) return;
  stopping = true;
  console.log(`mantad: ${why}, stopping`);
  daemon.stop().then(
    () => process.exit(0),
    (err: unknown) => {
      console.error(err);
      process.exit(1);
    },
  );
};
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => shutdown(signal));
// Started by the desktop app: stop when the app is gone, however it went.
const parent = parentPidFrom(process.env.MANTA_PARENT_PID);
if (parent) watchParent(parent, () => shutdown(`parent process ${parent} is gone`));
