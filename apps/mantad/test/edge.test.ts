import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAdapter } from "@manta/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { startWithFreePort } from "./free-port.ts";
import { CSP, Daemon, findNginx, isLoopbackBind, renderNginxConfig, resolveBind } from "../src/index.ts";

const nginx = findNginx();
const TOKEN = "a".repeat(64);
const base = { dir: "/tmp/manta-x", port: 7777, upstreamPort: 40000, token: TOKEN };

describe("renderNginxConfig with a web UI", () => {
  it("serves the root with index.html as the fallback, a strict CSP, and no dotfiles", () => {
    const conf = renderNginxConfig({ ...base, webRoot: "/srv/manta/web" });
    expect(conf).toContain('root "/srv/manta/web";');
    expect(conf).toContain("try_files $uri /index.html;");
    expect(conf).toContain(`Content-Security-Policy "${CSP}"`);
    expect(CSP).toContain("script-src 'self'");
    expect(CSP).toContain("frame-ancestors 'none'");
    expect(conf).toContain("location ~ /\\. { return 404; }");
    expect(conf).toContain('"public, max-age=31536000, immutable"');
    expect(renderNginxConfig(base)).not.toContain("index.html");
    expect(() => renderNginxConfig({ ...base, webRoot: '/srv/x"; autoindex on; "' })).toThrow(/directory/);
  });
});

describe("renderNginxConfig", () => {
  it("names the token, the ports and the hosts, and nothing else of the caller's", () => {
    const conf = renderNginxConfig({ ...base, hosts: ["pc.tail1234.ts.net"] });
    expect(conf).toContain(`"Bearer ${TOKEN}" 1`);
    expect(conf).toContain("listen 127.0.0.1:7777;");
    expect(conf).toContain("proxy_pass http://127.0.0.1:40000;");
    expect(conf).toContain("server_name 127.0.0.1 localhost pc.tail1234.ts.net;");
    expect(conf).toContain("return 444;"); // unknown Host
    expect(conf).not.toMatch(/\$arg_token[^;]*access_log/); // the access log has no query string
    expect(conf).toContain(`log_format manta '$remote_addr "$request_method $uri" $status $body_bytes_sent';`);
    expect(conf).toContain('pid "/tmp/manta-x/nginx.pid";');
  });

  it("refuses values that could add directives", () => {
    expect(() => renderNginxConfig({ ...base, token: `${TOKEN}"; return 200; #` })).toThrow(/token/);
    expect(() => renderNginxConfig({ ...base, token: "short" })).toThrow(/token/);
    expect(() => renderNginxConfig({ ...base, hosts: ["a.com; return 200"] })).toThrow(/host/);
    expect(() => renderNginxConfig({ ...base, hosts: ["evil\nserver_name x"] })).toThrow(/host/);
    expect(() => renderNginxConfig({ ...base, dir: '/tmp/x"; include /etc/passwd; "' })).toThrow(/directory/);
    expect(() => renderNginxConfig({ ...base, dir: "relative" })).toThrow(/directory/);
    expect(() => renderNginxConfig({ ...base, port: 0 })).toThrow(/port/);
    expect(() => renderNginxConfig({ ...base, upstreamPort: 70000 })).toThrow(/port/);
  });

  it.skipIf(!nginx)("is accepted by nginx -t", () => {
    const dir = mkdtempSync(join(tmpdir(), "manta-nginx-t-"));
    for (const sub of ["", "tmp/client", "tmp/proxy", "tmp/fastcgi", "tmp/uwsgi", "tmp/scgi"]) mkdirSync(join(dir, sub), { recursive: true });
    writeFileSync(join(dir, "nginx.conf"), renderNginxConfig({ ...base, dir }));
    const out = execFileSync(nginx!, ["-t", "-p", dir, "-c", join(dir, "nginx.conf"), "-e", join(dir, "error.log")], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    expect(out).toBe("");
  });
});

/** A stand-in for apps/web/dist. */
function webRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "mantad-web-"));
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "index.html"), "<!doctype html><title>Manta</title><div id=app></div>");
  writeFileSync(join(dir, "assets/app-1234.js"), "console.log('app')");
  writeFileSync(join(dir, "assets/app.css"), "body{}");
  writeFileSync(join(dir, "assets/blob.bin"), "x");
  writeFileSync(join(dir, ".env"), "SECRET=1");
  return dir;
}

const adapter: AgentAdapter = {
  id: "fake",
  capabilities: () => ({ streaming: true, ownTools: true, resumable: false, enforcement: "exact", billing: "metered" }),
  healthcheck: async () => ({ ok: true, detail: "" }),
  run: async () => ({ status: "succeeded", summary: "", artifacts: [], claims: [], usage: [] }),
  cancel: async () => {},
  stopAll: async () => {},
};

const daemons: Daemon[] = [];
afterEach(async () => {
  for (const d of daemons.splice(0)) await d.stop();
});

async function start(hosts: string[] = [], webRoot?: string, bind?: string) {
  const home = mkdtempSync(join(tmpdir(), "mantad-edge-"));
  const daemon = await startWithFreePort((p) => new Daemon({ home, port: p, adapters: [adapter], edge: { nginx: nginx!, hosts, ...(webRoot ? { webRoot } : {}), ...(bind ? { bind } : {}) } }));
  const port = Number(new URL(daemon.url).port);
  daemons.push(daemon);
  const auth = { authorization: `Bearer ${daemon.token}` };
  return { daemon, home, port, auth };
}

/** A request with a Host header of our choosing (fetch will not let us set one). */
const rawGet = (port: number, path: string, headers: Record<string, string>) =>
  new Promise<{ status: number } | "closed">((resolve) => {
    const req = request({ host: "127.0.0.1", port, path, headers }, (res) => (res.resume(), resolve({ status: res.statusCode ?? 0 })));
    req.on("error", () => resolve("closed"));
    req.end();
  });

describe("the address the edge listens on (MANTA_BIND, ADR 0016)", () => {
  it("is loopback unless said otherwise, and the config says so", () => {
    expect(renderNginxConfig(base)).toContain("listen 127.0.0.1:7777 default_server;");
    const conf = renderNginxConfig({ ...base, bind: "0.0.0.0" });
    expect(conf).toContain("listen 0.0.0.0:7777 default_server;");
    expect(conf).toContain("listen 0.0.0.0:7777;");
    expect(conf).not.toContain("listen 127.0.0.1");
    expect(conf).toContain("proxy_pass http://127.0.0.1:40000;"); // the daemon stays on loopback
    expect(() => renderNginxConfig({ ...base, bind: "0.0.0.0; listen 80" })).toThrow(/bind/);
  });

  it("refuses an address that faces a network unless the edge is there", () => {
    expect(resolveBind(undefined, false)).toBe("127.0.0.1");
    expect(resolveBind("127.0.0.2", false)).toBe("127.0.0.2");
    expect(resolveBind("0.0.0.0", true)).toBe("0.0.0.0");
    expect(() => resolveBind("0.0.0.0", false)).toThrow(/nginx edge/);
    expect(() => resolveBind("192.168.1.5", false)).toThrow(/nginx edge/);
    expect(() => resolveBind("localhost", true)).toThrow(/IPv4/);
    expect(() => resolveBind("::", true)).toThrow(/IPv4/);
    expect(isLoopbackBind("127.0.0.1")).toBe(true);
    expect(isLoopbackBind("0.0.0.0")).toBe(false);
  });

  it("makes the daemon program refuse to start on 0.0.0.0 without nginx, before it listens", () => {
    const main = join(import.meta.dirname, "../src/main.ts");
    const run = () => execFileSync(process.execPath, [main], { env: { ...process.env, MANTA_HOME: mkdtempSync(join(tmpdir(), "mantad-bind-")), MANTA_PORT: "0", MANTA_NGINX: "off", MANTA_BIND: "0.0.0.0" }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 20_000 });
    expect(run).toThrow(/MANTA_BIND=0\.0\.0\.0 faces a network/);
  });
});

describe.skipIf(!nginx)("behind nginx", () => {
  it("listens on the address it is given, serves through 127.0.0.1, and still closes an unknown Host", async () => {
    const { daemon, port, home, auth } = await start([], undefined, "0.0.0.0");
    expect(readFileSync(join(home, "nginx/nginx.conf"), "utf8")).toContain(`listen 0.0.0.0:${port};`);
    expect((await fetch(`${daemon.url}/api/projects`, { headers: auth })).status).toBe(200);
    expect(await rawGet(port, "/health", { host: "evil.example" })).toBe("closed");
    expect((await fetch(`${daemon.url}/api/projects`)).status).toBe(401);
  });

  it("serves on the public port with nginx in front, and the daemon on another port", async () => {
    const { daemon, port, home } = await start();
    expect(daemon.url).toBe(`http://127.0.0.1:${port}`);
    expect((await fetch(`${daemon.url}/health`)).status).toBe(200);
    expect(statSync(join(home, "nginx/nginx.conf")).mode & 0o777).toBe(0o600); // it holds the token
    expect(readFileSync(join(home, "nginx/nginx.conf"), "utf8")).toContain(daemon.token);
  });

  it("rejects without the token at the edge, accepts the header, and the query token only on events", async () => {
    const { daemon, auth } = await start();
    const unauthorized = await fetch(`${daemon.url}/api/projects`);
    expect(unauthorized.status).toBe(401);
    expect(await unauthorized.json()).toEqual({ error: "unauthorized", message: "missing or invalid token" });
    expect((await fetch(`${daemon.url}/api/projects`, { headers: { authorization: "Bearer nope" } })).status).toBe(401);
    expect((await fetch(`${daemon.url}/api/projects?token=${daemon.token}`)).status).toBe(401);
    expect((await fetch(`${daemon.url}/api/projects`, { headers: auth })).status).toBe(200);
    const events = await fetch(`${daemon.url}/api/events?token=${daemon.token}`);
    expect(events.status).toBe(200);
    await events.body!.cancel();
    expect((await fetch(`${daemon.url}/api/events?token=wrong`)).status).toBe(401);
  });

  it("closes the connection for a Host it does not know, and takes the ones it is given", async () => {
    const { port } = await start(["pc.tail1234.ts.net"]);
    expect(await rawGet(port, "/health", { host: "evil.example.com" })).toBe("closed");
    expect(await rawGet(port, "/health", { host: "pc.tail1234.ts.net" })).toEqual({ status: 200 });
    expect(await rawGet(port, "/health", { host: `localhost:${port}` })).toEqual({ status: 200 });
  });

  it("limits the request rate per address, and recovers", async () => {
    const { daemon, auth } = await start();
    const burst = await Promise.all(Array.from({ length: 300 }, () => fetch(`${daemon.url}/api/runs`, { headers: auth }).then(async (r) => (await r.arrayBuffer(), r.status))));
    expect(burst).toContain(200);
    expect(burst).toContain(429);
    await new Promise((r) => setTimeout(r, 2500));
    expect((await fetch(`${daemon.url}/api/runs`, { headers: auth })).status).toBe(200);
  });

  it("limits the body size at the edge, in JSON", async () => {
    const { daemon, auth } = await start();
    const res = await fetch(`${daemon.url}/api/runs`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ prompt: "x".repeat(70_000) }) });
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ error: "payload_too_large" });
  });

  it("answers unknown routes with JSON and adds security headers", async () => {
    const { daemon } = await start();
    const res = await fetch(`${daemon.url}/nothing`);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: "not_found" });
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("server")).toBe("nginx"); // no version
  });

  it("streams events as they happen, without buffering", async () => {
    const { daemon, auth } = await start();
    const res = await fetch(`${daemon.url}/api/events?token=${daemon.token}`);
    const reader = res.body!.getReader();
    const first = await Promise.race([reader.read(), new Promise<"slow">((r) => setTimeout(() => r("slow"), 3000))]);
    expect(first).not.toBe("slow"); // the ": connected" comment arrives at once
    const repo = mkdtempSync(join(tmpdir(), "mantad-edge-repo-"));
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    const added = await fetch(`${daemon.url}/api/projects`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ path: repo }) });
    expect(added.status).toBe(201);
    let text = "";
    const decoder = new TextDecoder();
    const deadline = Date.now() + 3000;
    while (!text.includes("event: project.added") && Date.now() < deadline) {
      const r = await Promise.race([reader.read(), new Promise<"slow">((x) => setTimeout(() => x("slow"), 500))]);
      if (r !== "slow" && r.value) text += decoder.decode(r.value, { stream: true });
    }
    expect(text).toContain("event: project.added");
    await reader.cancel();
  });

  it("serves the web UI without a token, falls back to index.html for the app's routes, and keeps the API protected", async () => {
    const { daemon } = await start([], webRoot());
    const home = await fetch(`${daemon.url}/`);
    expect(home.status).toBe(200);
    expect(await home.text()).toContain("<title>Manta</title>");
    expect(home.headers.get("content-security-policy")).toBe(CSP);
    expect(home.headers.get("cache-control")).toBe("no-store");
    expect(home.headers.get("x-frame-options")).toBe("DENY");

    const deep = await fetch(`${daemon.url}/runs/calm-manta`);
    expect(deep.status).toBe(200);
    expect(await deep.text()).toContain("<title>Manta</title>");

    expect(home.headers.get("content-type")).toBe("text/html");
    const asset = await fetch(`${daemon.url}/assets/app-1234.js`);
    expect(asset.status).toBe(200);
    expect(asset.headers.get("content-type")).toBe("text/javascript"); // a browser refuses a module served as anything else
    expect((await fetch(`${daemon.url}/assets/app.css`)).headers.get("content-type")).toBe("text/css");
    expect((await fetch(`${daemon.url}/assets/blob.bin`)).headers.get("content-type")).toBe("application/octet-stream");
    expect(asset.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(asset.headers.get("content-security-policy")).toBe(CSP);
    expect((await fetch(`${daemon.url}/assets/missing.js`)).status).toBe(404);

    expect((await fetch(`${daemon.url}/.env`)).status).toBe(404);
    // Dot-dot segments are normalised away: what comes back is the app's own index, never a file outside the root.
    const escape = await fetch(`${daemon.url}/%2e%2e/%2e%2e/%2e%2e/etc/passwd`);
    const escaped = await escape.text();
    expect(escaped).not.toContain("root:");
    expect(escaped).toContain("<title>Manta</title>");
    expect((await fetch(`${daemon.url}/`, { method: "POST", body: "x" })).status).toBe(403);
    expect((await fetch(`${daemon.url}/api/projects`)).status).toBe(401); // the API is not part of the UI
    expect((await fetch(`${daemon.url}/api/nothing`, { headers: { authorization: `Bearer ${daemon.token}` } })).status).toBe(404);
  });

  it("reports nginx's own message when it cannot start (port taken)", async () => {
    const { port } = await start();
    const home = mkdtempSync(join(tmpdir(), "mantad-edge2-"));
    const second = new Daemon({ home, port, adapters: [adapter], edge: { nginx: nginx! } });
    await expect(second.start()).rejects.toThrow(/nginx/);
    second.store.close();
  });

  it("stops nginx with the daemon", async () => {
    const { daemon, port, home } = await start();
    const pid = Number(readFileSync(join(home, "nginx/nginx.pid"), "utf8").trim());
    expect(() => process.kill(pid, 0)).not.toThrow();
    daemons.splice(daemons.indexOf(daemon), 1);
    await daemon.stop();
    await new Promise((r) => setTimeout(r, 200));
    expect(() => process.kill(pid, 0)).toThrow();
    expect(await rawGet(port, "/health", {})).toBe("closed");
  });
});
