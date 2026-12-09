import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import http from "node:http";
import net from "node:net";
import { createHash } from "node:crypto";
import type { AgentAdapter } from "@manta/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { Daemon, VSCODE_PIN, findNginx, installVscode } from "../src/index.ts";
import { forwardHeaders } from "../src/code-host.ts";

const adapter: AgentAdapter = {
  id: "fake",
  capabilities: () => ({ streaming: true, ownTools: true, resumable: false, enforcement: "exact", billing: "metered" }),
  healthcheck: async () => ({ ok: true, detail: "" }),
  run: async () => ({ status: "succeeded", summary: "", artifacts: [], claims: [], usage: [] }),
  cancel: async () => {},
  stopAll: async () => {},
};

/**
 * A stand-in for OpenVSCode Server: parses the same flags, serves the base path over HTTP, echoes WebSocket text frames'
 * raw bytes after a 101, and reports the Cookie header it was given.
 */
const FAKE = `#!/usr/bin/env node
const http = require("node:http");
const a = process.argv.slice(2);
const get = (f) => a[a.indexOf(f) + 1];
const base = get("--server-base-path"), port = Number(get("--port"));
if (get("--default-folder").includes("-die-")) { console.error("boom: no space left"); process.exit(3); }
const server = http.createServer((req, res) => {
  if (!req.url.startsWith(base)) { res.statusCode = 404; return res.end("outside"); }
  res.setHeader("x-fake-folder", get("--default-folder"));
  res.setHeader("x-fake-args", a.join(" "));
  res.setHeader("x-fake-cookie", req.headers.cookie || "");
  res.setHeader("x-fake-host", req.headers.host || "");
  if (req.headers["x-want-html"]) { res.setHeader("content-type", "text/html"); res.setHeader("x-fake-accept-encoding", req.headers["accept-encoding"] || ""); return res.end("<html><head><title>wb</title></head><body>wb</body></html>"); }
  let n = 0; req.on("data", (d) => (n += d.length)); req.on("end", () => res.end("workbench " + req.method + " " + n));
});
server.on("upgrade", (req, sock) => {
  sock.write("HTTP/1.1 101 Switching Protocols\\r\\nupgrade: websocket\\r\\nconnection: Upgrade\\r\\n\\r\\n");
  sock.on("data", (d) => sock.write(d));
});
server.listen(port, "127.0.0.1");
process.on("SIGTERM", () => process.exit(0));
`;

function fakeServerDir(): { dir: string; binary: string } {
  const dir = mkdtempSync(join(tmpdir(), "mantad-vscode-"));
  mkdirSync(join(dir, "bin"));
  const binary = join(dir, "bin", "openvscode-server");
  writeFileSync(binary, FAKE);
  chmodSync(binary, 0o755);
  return { dir, binary };
}

const daemons: Daemon[] = [];
afterEach(async () => {
  for (const d of daemons.splice(0)) await d.stop();
});

async function start(opts: { installed?: boolean; idleMs?: number; dies?: boolean; nginx?: string; keymap?: "intellij" | "vscode" } = {}) {
  const fake = fakeServerDir();
  const home = mkdtempSync(join(tmpdir(), "mantad-code-"));
  const port = opts.nginx ? await new Promise<number>((resolve) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)); }); }) : 0;
  const daemon = new Daemon({ home, port, adapters: [adapter], ...(opts.nginx ? { edge: { nginx: opts.nginx } } : {}), code: { serverDir: opts.installed === false ? join(home, "none") : fake.dir, ...(opts.keymap ? { keymap: opts.keymap } : {}), ...(opts.idleMs !== undefined ? { idleMs: opts.idleMs } : {}) } });
  daemons.push(daemon);
  await daemon.start();
  const api = (path: string, init: RequestInit = {}) =>
    fetch(`${daemon.url}${path}`, { ...init, headers: { authorization: `Bearer ${daemon.token}`, ...(init.body ? { "content-type": "application/json" } : {}), ...(init.headers as object) } });
  // A project and a workspace folder to open an editor on.
  const folder = mkdtempSync(join(tmpdir(), opts.dies ? "mantad-ws-die-" : "mantad-ws-"));
  const { execFileSync } = await import("node:child_process");
  execFileSync("git", ["init", "-q", folder]);
  const project = (await (await api("/api/projects", { method: "POST", body: JSON.stringify({ path: folder }) })).json()) as { id: string };
  const wsId = "ws_test1";
  daemon.store.append([{ type: "workspace.created", run_id: null, task_id: null, actor: { kind: "system", component: "test" }, payload: { workspace_id: wsId, project_id: project.id, name: "main", kind: "folder", path: folder } }]);
  return { daemon, api, wsId, folder };
}

const cookieOf = (res: Response): string => (res.headers.get("set-cookie") ?? "").split(";")[0]!;

describe("the editor skin", () => {
  it("adds one stylesheet link to the workbench page and serves that stylesheet itself, behind the same cookie", async () => {
    const { daemon, api, wsId } = await start();
    const opened = await api(`/api/workspaces/${wsId}/code`, { method: "POST" });
    const cookie = cookieOf(opened);
    const page = await fetch(`${daemon.url}/code/${wsId}/`, { headers: { cookie, "x-want-html": "1", "accept-encoding": "gzip" } });
    const html = await page.text();
    expect(html).toContain(`<link rel="stylesheet" href="/code/${wsId}/_manta/skin.css"></head>`);
    expect(page.headers.get("content-length")).toBe(String(Buffer.byteLength(html)));
    expect(page.headers.get("x-fake-accept-encoding")).toBe(""); // asked for the page uncompressed

    const css = await fetch(`${daemon.url}/code/${wsId}/_manta/skin.css`, { headers: { cookie } });
    expect(css.status).toBe(200);
    expect(css.headers.get("content-type")).toContain("text/css");
    expect(await css.text()).toContain("border-radius");
    expect((await fetch(`${daemon.url}/code/${wsId}/_manta/skin.css`)).status).toBe(401); // no cookie, no stylesheet

    const other = await fetch(`${daemon.url}/code/${wsId}/static/x.js`, { headers: { cookie } }); // anything else passes through untouched
    expect(await other.text()).toBe("workbench GET 0");
  });
});

describe("the code host: one VS Code server per open workspace, behind the gateway", () => {
  it("opens an editor with its flags, a cookie for its path only, and an event", async () => {
    const { daemon, api, wsId, folder } = await start();
    const res = await api(`/api/workspaces/${wsId}/code`, { method: "POST" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: `/code/${wsId}/` });
    const setCookie = res.headers.get("set-cookie")!;
    expect(setCookie).toContain(`Path=/code/${wsId}/`);
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/SameSite=Strict/);
    expect(setCookie).not.toContain(daemon.token); // derived, never the token itself

    const page = await fetch(`${daemon.url}/code/${wsId}/`, { headers: { cookie: cookieOf(res) } });
    expect(page.status).toBe(200);
    expect(await page.text()).toBe("workbench GET 0");
    expect(page.headers.get("x-fake-folder")).toBe(folder);
    const args = page.headers.get("x-fake-args")!;
    for (const flag of ["--host 127.0.0.1", "--without-connection-token", `--server-base-path /code/${wsId}`, "--telemetry-level off"]) expect(args).toContain(flag);
    expect(page.headers.get("x-fake-cookie")).toBe(""); // our cookie never reaches the VS Code server

    expect(readFileSync(join(daemon.paths.home, "code", wsId, "owner"), "utf8")).toMatch(new RegExp(`^${process.pid} \\d+\n$`)); // who to ask before calling it an orphan
    // Manta's machine settings reach the editor: no welcome page or AI chat, and Workspace Trust is left on.
    const settings = JSON.parse(readFileSync(join(daemon.paths.home, "code", wsId, "user", "Machine", "settings.json"), "utf8"));
    expect(settings).toMatchObject({ "workbench.startupEditor": "none", "chat.disableAIFeatures": true, "telemetry.telemetryLevel": "off" });
    expect(settings).toMatchObject({ "workbench.activityBar.location": "top", "window.commandCenter": false, "workbench.layoutControl.enabled": false, "breadcrumbs.enabled": false, "editor.minimap.enabled": false });
    expect(settings["editor.fontFamily"]).toContain("JetBrains Mono");
    expect(settings).not.toHaveProperty("security.workspace.trust.enabled");
    // The IntelliJ-like keymap is installed where the editor looks for extensions.
    const keymap = JSON.parse(readFileSync(join(daemon.paths.home, "code", "extensions", "manta.intellij-1.0.0", "package.json"), "utf8"));
    expect(keymap.contributes.keybindings.some((b: { key: string }) => b.key === "ctrl+d")).toBe(true);
    const events = daemon.store.events({ afterSeq: 0, limit: 100 }).filter((e) => e.type.startsWith("code."));
    expect(events.map((e) => e.type)).toEqual(["code.opened"]);
    expect(events[0]!.actor).toEqual({ kind: "system", component: "code-host" });
    expect(await (await api("/api/code")).json()).toEqual([wsId]);
  });

  it("paints the editor with the theme the page sends, now and on a change, and refuses a bad one", async () => {
    const { daemon, api, wsId } = await start();
    const tokens = Object.fromEntries(["bg", "surface", "raised", "line", "text", "muted", "accent", "accent-deep", "on-accent", "attention", "danger", "ok", "syn-keyword", "syn-string", "syn-fn", "syn-var", "syn-type", "syn-comment"].map((t) => [t, "#112233"]));
    const file = join(daemon.paths.home, "code", wsId, "user", "Machine", "settings.json");
    const open = (body: unknown) => api(`/api/workspaces/${wsId}/code`, { method: "POST", body: JSON.stringify(body) });

    expect((await open({ theme: { scheme: "dark", tokens } })).status).toBe(200);
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ "workbench.colorTheme": "Default Dark Modern", "workbench.startupEditor": "none" });

    // Already running: the same call rewrites the settings the running editor watches.
    expect((await open({ theme: { scheme: "light", tokens: { ...tokens, bg: "#ffffff" } } })).status).toBe(200);
    const after = JSON.parse(readFileSync(file, "utf8"));
    expect(after["workbench.colorTheme"]).toBe("Default Light Modern");
    expect(after["workbench.colorCustomizations"]["sideBar.background"]).toBe("#ffffff");

    const bad = await open({ theme: { scheme: "dark", tokens: { ...tokens, bg: "red" } } });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: "bad_theme" });
    expect(JSON.parse(readFileSync(file, "utf8"))["workbench.colorTheme"]).toBe("Default Light Modern"); // a bad theme changes nothing
  });

  it("leaves VS Code as it is when asked to (keymap vscode)", async () => {
    const { daemon, api, wsId } = await start({ keymap: "vscode" });
    expect((await api(`/api/workspaces/${wsId}/code`, { method: "POST" })).status).toBe(200);
    expect(existsSync(join(daemon.paths.home, "code", "extensions", "manta.intellij-1.0.0"))).toBe(false);
  });

  it("refuses the editor without the cookie, with another workspace's cookie, or with the API token as a cookie", async () => {
    const { daemon, api, wsId } = await start();
    const res = await api(`/api/workspaces/${wsId}/code`, { method: "POST" });
    const good = cookieOf(res);
    expect((await fetch(`${daemon.url}/code/${wsId}/`)).status).toBe(401);
    expect((await fetch(`${daemon.url}/code/${wsId}/`, { headers: { authorization: `Bearer ${daemon.token}` } })).status).toBe(401); // the header is for the API
    expect((await fetch(`${daemon.url}/code/${wsId}/`, { headers: { cookie: `manta_code=${daemon.token}` } })).status).toBe(401);
    expect((await fetch(`${daemon.url}/code/ws_other/`, { headers: { cookie: good } })).status).toBe(401); // the cookie is per workspace
    expect((await fetch(`${daemon.url}/code/${wsId}/x`, { headers: { cookie: good } })).status).toBe(200);
  });

  it("needs the API token to open one, and a known workspace", async () => {
    const { daemon, api } = await start();
    expect((await fetch(`${daemon.url}/api/workspaces/ws_test1/code`, { method: "POST" })).status).toBe(401);
    expect((await api("/api/workspaces/ws_nope/code", { method: "POST" })).status).toBe(404);
    expect((await api("/api/workspaces/..%2Fx/code", { method: "POST" })).status).toBe(404);
  });

  it("forwards bodies and methods untouched, and redirects the bare path", async () => {
    const { daemon, api, wsId } = await start();
    const cookie = cookieOf(await api(`/api/workspaces/${wsId}/code`, { method: "POST" }));
    const post = await fetch(`${daemon.url}/code/${wsId}/x`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ a: 1 }) });
    expect(await post.text()).toBe("workbench POST 7");
    const bare = await fetch(`${daemon.url}/code/${wsId}?folder=x`, { headers: { cookie }, redirect: "manual" });
    expect(bare.status).toBe(308);
    expect(bare.headers.get("location")).toBe(`/code/${wsId}/?folder=x`);
  });

  it("carries a WebSocket both ways, and only for the right Origin and cookie", async () => {
    const { daemon, api, wsId } = await start();
    const cookie = cookieOf(await api(`/api/workspaces/${wsId}/code`, { method: "POST" }));
    const url = new URL(daemon.url);
    const upgrade = (headers: Record<string, string>) =>
      new Promise<{ status: string; echoed: string }>((resolve, reject) => {
        const sock = net.connect(Number(url.port), "127.0.0.1", () => {
          const h = { host: `127.0.0.1:${url.port}`, connection: "Upgrade", upgrade: "websocket", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-version": "13", ...headers };
          sock.write(`GET /code/${wsId}/stable-abc?x=1 HTTP/1.1\r\n${Object.entries(h).map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\n\r\n`);
        });
        let buf = "";
        let sent = false;
        sock.on("data", (d) => {
          buf += d.toString();
          if (buf.startsWith("HTTP/1.1 101") && !sent) {
            sent = true;
            sock.write("ping-through-the-gateway");
          }
          if (buf.includes("ping-through-the-gateway")) {
            sock.destroy();
            resolve({ status: buf.split("\r\n")[0]!, echoed: "ping-through-the-gateway" });
          }
          if (!buf.startsWith("HTTP/1.1 101") && buf.includes("\r\n\r\n")) {
            sock.destroy();
            resolve({ status: buf.split("\r\n")[0]!, echoed: "" });
          }
        });
        sock.on("error", reject);
        setTimeout(() => (sock.destroy(), reject(new Error("timeout"))), 5000);
      });
    expect(await upgrade({ cookie, origin: daemon.url })).toEqual({ status: "HTTP/1.1 101 Switching Protocols", echoed: "ping-through-the-gateway" });
    expect((await upgrade({ origin: daemon.url })).status).toBe("HTTP/1.1 401 Unauthorized");
    expect((await upgrade({ cookie, origin: "http://evil.example" })).status).toBe("HTTP/1.1 403 Forbidden"); // cross-site socket hijacking
    expect((await upgrade({ cookie, origin: "not a url" })).status).toBe("HTTP/1.1 403 Forbidden");
    expect((await upgrade({ cookie, host: "evil.example" })).status).toBe("HTTP/1.1 403 Forbidden"); // DNS rebinding
  });

  it("says plainly that the server is not installed, and when the editor is not open", async () => {
    const { daemon, api, wsId } = await start({ installed: false });
    const res = await api(`/api/workspaces/${wsId}/code`, { method: "POST" });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: "editor_not_installed", message: expect.stringContaining("make vscode-install") });
    expect(((await (await api(`/api/workspaces/${wsId}/code`, { method: "POST" })).json()) as { message: string }).message).toContain(`MANTA_VSCODE_DIR=${daemon.code.serverDir}`); // names where it looked
    expect(daemon.code.installed).toBe(false);
    // With a valid cookie but no editor running: a plain 404, not a hang.
    const cookie = `manta_code=${daemon.code.cookieValue(wsId)}`;
    const closed = await fetch(`${daemon.url}/code/${wsId}/`, { headers: { cookie } });
    expect(closed.status).toBe(404);
    expect(await closed.json()).toMatchObject({ error: "not_open" });
  });

  it("reports why a server that dies at start did not start", async () => {
    const { api, wsId } = await start({ dies: true });
    const res = await api(`/api/workspaces/${wsId}/code`, { method: "POST" });
    expect(res.status).toBe(502);
    expect(((await res.json()) as { message: string }).message).toContain("boom: no space left");
  });

  it("closes an editor on request, with an event, and starts a fresh one after", async () => {
    const { daemon, api, wsId } = await start();
    await api(`/api/workspaces/${wsId}/code`, { method: "POST" });
    expect(await (await api(`/api/workspaces/${wsId}/code`, { method: "DELETE" })).json()).toEqual({ closed: true });
    expect(await (await api(`/api/workspaces/${wsId}/code`, { method: "DELETE" })).json()).toEqual({ closed: false });
    expect(await (await api("/api/code")).json()).toEqual([]);
    const reasons = daemon.store.events({ afterSeq: 0, limit: 100 }).filter((e) => e.type === "code.closed").map((e) => (e.payload as { reason: string }).reason);
    expect(reasons).toEqual(["user"]);
    expect((await api(`/api/workspaces/${wsId}/code`, { method: "POST" })).status).toBe(200);
  });

  it("shares one start between concurrent opens", async () => {
    const { daemon, api, wsId } = await start();
    const results = await Promise.all([1, 2, 3].map(() => api(`/api/workspaces/${wsId}/code`, { method: "POST" })));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(daemon.store.events({ afterSeq: 0, limit: 100 }).filter((e) => e.type === "code.opened")).toHaveLength(1);
  });

  it("stops an idle editor, keeps one with an open page, and stops all on shutdown", async () => {
    let clock = 1_000_000;
    const { daemon, api, wsId } = await start({ idleMs: 60_000 });
    // The daemon's own clock is real; drive the sweep with the host's injected one through a fresh time source.
    (daemon.code as unknown as { now: () => number }).now = () => clock;
    await api(`/api/workspaces/${wsId}/code`, { method: "POST" });
    (daemon.code as unknown as { running: Map<string, { lastActivity: number }> }).running.get(wsId)!.lastActivity = clock;
    clock += 59_000;
    expect(await daemon.code.sweep()).toEqual([]);
    clock += 2_000;
    expect(await daemon.code.sweep()).toEqual([wsId]);
    expect(daemon.code.isOpen(wsId)).toBe(false);
    expect(daemon.store.events({ afterSeq: 0, limit: 100 }).filter((e) => e.type === "code.closed").map((e) => (e.payload as { reason: string }).reason)).toEqual(["idle"]);
    await api(`/api/workspaces/${wsId}/code`, { method: "POST" });
    await daemon.stop();
    daemons.length = 0;
    expect(existsSync(join(daemon.paths.home, "code", wsId))).toBe(true); // per-workspace state lives under <home>/code
  });
});

describe.skipIf(!findNginx())("the editor behind nginx", () => {
  it("reaches the editor with the client's Host and carries a WebSocket through both proxies", async () => {
    const { daemon, api, wsId } = await start({ nginx: findNginx()! });
    const res = await api(`/api/workspaces/${wsId}/code`, { method: "POST" });
    expect(res.status).toBe(200);
    const cookie = cookieOf(res);
    const url = new URL(daemon.url);
    const page = await fetch(`${daemon.url}/code/${wsId}/`, { headers: { cookie } });
    expect(page.status).toBe(200);
    expect(await page.text()).toBe("workbench GET 0");
    expect(page.headers.get("x-fake-host")).toBe(url.host); // VS Code compares Origin with this
    expect(page.headers.get("x-frame-options")).toBeNull();
    expect((await fetch(`${daemon.url}/code/${wsId}/`)).status).toBe(401); // no cookie: the daemon says so through nginx
    // A workbench loading: hundreds of files over the ~6 connections a browser opens, far above the API's 30 requests a second.
    const statuses: number[] = [];
    for (let batch = 0; batch < 40; batch++) statuses.push(...(await Promise.all(Array.from({ length: 6 }, () => fetch(`${daemon.url}/code/${wsId}/x`, { headers: { cookie } }).then((r) => r.status)))));
    expect(statuses).toHaveLength(240);
    expect(statuses.every((s) => s === 200)).toBe(true);

    const echoed = await new Promise<string>((resolve, reject) => {
      const sock = net.connect(Number(url.port), "127.0.0.1", () => {
        sock.write(`GET /code/${wsId}/sock HTTP/1.1\r\nhost: ${url.host}\r\norigin: ${daemon.url}\r\ncookie: ${cookie}\r\nconnection: Upgrade\r\nupgrade: websocket\r\nsec-websocket-key: dGhlIHNhbXBsZSBub25jZQ==\r\nsec-websocket-version: 13\r\n\r\n`);
      });
      let buf = "";
      sock.on("data", (d) => {
        buf += d.toString();
        if (buf.includes("101") && !buf.includes("through-nginx")) sock.write("through-nginx");
        if (buf.includes("through-nginx") && buf.includes("101")) (sock.destroy(), resolve("ok"));
      });
      sock.on("error", reject);
      setTimeout(() => (sock.destroy(), reject(new Error(`timeout; got ${buf}`))), 5000);
    });
    expect(echoed).toBe("ok");
  });
});

describe("forwardHeaders", () => {
  it("removes only Manta's cookie", () => {
    expect(forwardHeaders({ cookie: "a=1; manta_code=secret; b=2", host: "h" })).toEqual({ cookie: "a=1; b=2", host: "h" });
    expect(forwardHeaders({ cookie: "manta_code=secret" })).toEqual({});
  });
});

describe("installing the pinned server", () => {
  const tarballOf = async () => {
    const { execFileSync } = await import("node:child_process");
    const src = mkdtempSync(join(tmpdir(), "mantad-tar-"));
    mkdirSync(join(src, "pkg", "bin"), { recursive: true });
    writeFileSync(join(src, "pkg", "bin", "openvscode-server"), "#!/bin/sh\n");
    const out = join(src, "x.tar.gz");
    execFileSync("tar", ["-czf", out, "-C", src, "pkg"]);
    return (await import("node:fs")).readFileSync(out);
  };

  it("pins a version and a SHA-256", () => {
    expect(VSCODE_PIN.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(VSCODE_PIN.url).toContain(VSCODE_PIN.tag);
    expect(VSCODE_PIN.url.startsWith("https://github.com/gitpod-io/openvscode-server/releases/download/")).toBe(true);
  });

  it("refuses a download whose digest is not the pinned one, and unpacks nothing", async () => {
    const dir = join(mkdtempSync(join(tmpdir(), "mantad-inst-")), "vscode");
    const body = await tarballOf();
    expect(createHash("sha256").update(body).digest("hex")).not.toBe(VSCODE_PIN.sha256);
    const fetchImpl = (async () => new Response(body)) as typeof fetch;
    await expect(installVscode(dir, fetchImpl)).rejects.toThrow(/not the pinned/);
    expect(existsSync(dir)).toBe(false);
    expect(existsSync(`${dir}.installing`)).toBe(false);
  });

  it("refuses a failed download", async () => {
    const dir = join(mkdtempSync(join(tmpdir(), "mantad-inst-")), "vscode");
    await expect(installVscode(dir, (async () => new Response("no", { status: 404 })) as typeof fetch)).rejects.toThrow(/HTTP 404/);
    expect(existsSync(dir)).toBe(false);
  });
});
