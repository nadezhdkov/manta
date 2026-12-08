import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAdapter } from "@manta/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { Daemon, findNginx, renderNginxConfig } from "../src/index.ts";

const nginx = findNginx();
const TOKEN = "a".repeat(64);
const base = { dir: "/tmp/manta-x", port: 7777, upstreamPort: 40000, token: TOKEN };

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

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });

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

async function start(hosts: string[] = []) {
  const home = mkdtempSync(join(tmpdir(), "mantad-edge-"));
  const port = await freePort();
  const daemon = new Daemon({ home, port, adapters: [adapter], edge: { nginx: nginx!, hosts } });
  daemons.push(daemon);
  await daemon.start();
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

describe.skipIf(!nginx)("behind nginx", () => {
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
