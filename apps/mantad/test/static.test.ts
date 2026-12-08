import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import type { AgentAdapter } from "@manta/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { CSP, Daemon, contentTypeOf } from "../src/index.ts";

const adapter: AgentAdapter = {
  id: "fake",
  capabilities: () => ({ streaming: true, ownTools: true, resumable: false, enforcement: "exact", billing: "metered" }),
  healthcheck: async () => ({ ok: true, detail: "" }),
  run: async () => ({ status: "succeeded", summary: "", artifacts: [], claims: [], usage: [] }),
  cancel: async () => {},
  stopAll: async () => {},
};

/** A stand-in for apps/web/dist, with a secret next to it and a symlink that tries to reach it. */
function site(): { root: string; outside: string } {
  const base = mkdtempSync(join(tmpdir(), "mantad-site-"));
  const root = join(base, "dist");
  mkdirSync(join(root, "assets"), { recursive: true });
  writeFileSync(join(root, "index.html"), "<!doctype html><title>Manta</title><div id=app></div>");
  writeFileSync(join(root, "assets/app-1234.js"), "console.log('app')");
  writeFileSync(join(root, "assets/app.css"), "body{}");
  writeFileSync(join(root, "assets/blob.bin"), "x");
  writeFileSync(join(root, ".env"), "SECRET=1");
  mkdirSync(join(root, ".git"));
  writeFileSync(join(root, ".git/config"), "[core]");
  writeFileSync(join(base, "secret.txt"), "TOP SECRET");
  symlinkSync(join(base, "secret.txt"), join(root, "assets/link.txt"));
  symlinkSync(base, join(root, "assets/up"));
  return { root, outside: join(base, "secret.txt") };
}

const daemons: Daemon[] = [];
afterEach(async () => {
  for (const d of daemons.splice(0)) await d.stop();
});

async function start(webRoot?: string) {
  const daemon = new Daemon({ home: mkdtempSync(join(tmpdir(), "mantad-static-")), port: 0, adapters: [adapter], ...(webRoot ? { webRoot } : {}) });
  daemons.push(daemon);
  await daemon.start();
  return daemon;
}

/** A raw request, so the path reaches the daemon exactly as written (fetch normalises it). */
const raw = (daemon: Daemon, path: string, method = "GET") =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const url = new URL(daemon.url);
    const req = request({ host: url.hostname, port: url.port, path, method, headers: { host: `127.0.0.1:${url.port}` } }, (res) => {
      let body = "";
      res.on("data", (d: Buffer) => (body += d));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end();
  });

describe("the daemon serving the web UI itself (no nginx)", () => {
  it("serves the app at / and for its own routes, without a token, with the CSP", async () => {
    const d = await start(site().root);
    for (const path of ["/", "/runs/calm-manta", "/workspaces", "/sign-in"]) {
      const res = await fetch(`${d.url}${path}`);
      expect(res.status, path).toBe(200);
      expect(await res.text()).toContain("<title>Manta</title>");
      expect(res.headers.get("content-type")).toBe("text/html");
      expect(res.headers.get("content-security-policy")).toBe(CSP);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("x-frame-options")).toBe("DENY");
    }
  });

  it("serves assets with their types and immutable caching, and 404s a missing one", async () => {
    const d = await start(site().root);
    const js = await fetch(`${d.url}/assets/app-1234.js`);
    expect(js.headers.get("content-type")).toBe("text/javascript"); // a browser refuses a module served as anything else
    expect(js.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(await js.text()).toBe("console.log('app')");
    expect((await fetch(`${d.url}/assets/app.css`)).headers.get("content-type")).toBe("text/css");
    expect((await fetch(`${d.url}/assets/blob.bin`)).headers.get("content-type")).toBe("application/octet-stream");
    expect((await fetch(`${d.url}/assets/missing.js`)).status).toBe(404); // not the app's index
    expect((await fetch(`${d.url}/favicon.ico`)).status).toBe(404); // has an extension: not an app route
  });

  it("answers HEAD without a body, and refuses to write", async () => {
    const d = await start(site().root);
    const head = await raw(d, "/assets/app-1234.js", "HEAD");
    expect(head).toEqual({ status: 200, body: "" });
    expect((await raw(d, "/", "POST")).status).toBe(405);
    expect((await raw(d, "/assets/app.css", "DELETE")).status).toBe(405);
  });

  it("never serves dotfiles, traversal, or what a symlink points outside the root", async () => {
    const s = site();
    const d = await start(s.root);
    const refused = [
      "/.env",
      "/.git/config",
      "/assets/../.env",
      "/%2e%2e/secret.txt",
      "/assets/%2e%2e/%2e%2e/secret.txt",
      "/..%2fsecret.txt",
      "/assets/..%5c..%5csecret.txt",
      "/assets/app.css%00.png",
      "/%E0%A4%A", // malformed escape
      "/assets/link.txt", // symlink to a file outside
      "/assets/up/secret.txt", // symlink to a directory outside
    ];
    for (const path of refused) {
      const res = await raw(d, path);
      expect(res.body, path).not.toContain("TOP SECRET");
      expect(res.body, path).not.toContain("SECRET=1");
      expect(res.body, path).not.toContain("[core]");
      expect([404, 400], path).toContain(res.status);
    }
  });

  it("leaves the API to the token: the files are public, the data is not", async () => {
    const d = await start(site().root);
    expect((await fetch(`${d.url}/api/projects`)).status).toBe(401);
    expect((await fetch(`${d.url}/api/nothing`)).status).toBe(401);
    const authed = await fetch(`${d.url}/api/nothing`, { headers: { authorization: `Bearer ${d.token}` } });
    expect(authed.status).toBe(404);
    expect(await authed.json()).toEqual({ error: "not_found", message: "no such route" }); // not the app's index
    expect((await fetch(`${d.url}/health`)).status).toBe(200);
  });

  it("is a plain JSON 404 for everything that is not the API when there is no web UI to serve", async () => {
    const d = await start();
    const res = await fetch(`${d.url}/`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found", message: "no such route" });
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect((await fetch(`${d.url}/runs/x`)).status).toBe(404);
  });

  it("types what it knows and downloads the rest", () => {
    expect(contentTypeOf("a/app.JS")).toBe("text/javascript");
    expect(contentTypeOf("x.svg")).toBe("image/svg+xml");
    expect(contentTypeOf("x.exe")).toBe("application/octet-stream");
    expect(contentTypeOf("noext")).toBe("application/octet-stream");
  });
});
