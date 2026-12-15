import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAdapter } from "@manta/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { BrowseError, Daemon, detectTailscale, listDirectory, servedUrl, suggestRepos, tailnetName } from "../src/index.ts";

const adapter = (ok: boolean): AgentAdapter => ({
  id: ok ? "good" : "bad",
  capabilities: () => ({ streaming: true, ownTools: true, resumable: false, enforcement: "exact", billing: "metered" }),
  healthcheck: async () => (ok ? { ok: true, detail: "1.2.3" } : { ok: false, detail: "spawn bad ENOENT" }),
  run: async () => ({ status: "succeeded", summary: "", artifacts: [], claims: [], usage: [] }),
  cancel: async () => {},
  stopAll: async () => {},
});

const dirs: string[] = [];
const tmp = (prefix: string): string => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};
const daemons: Daemon[] = [];
afterEach(async () => {
  for (const d of daemons.splice(0)) await d.stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A home folder with a few projects in the usual places. */
function fakeHome(): string {
  const home = tmp("onb-home-");
  for (const p of ["code/api/.git", "Documents/work/site/.git", "Documents/a/b/c/deep/.git", "code/node_modules/dep/.git", "projects/plain/src", ".hidden/secret/.git", "Documents/notes"]) mkdirSync(join(home, p), { recursive: true });
  return home;
}

describe("looking at folders", () => {
  it("lists the folders one level down, leaves out hidden ones and marks repositories", async () => {
    const home = fakeHome();
    const top = await listDirectory(home);
    expect(top.parent).toBeNull();
    expect(top.entries.map((e) => e.name)).toEqual(["code", "Documents", "projects"]);
    const code = await listDirectory(home, join(home, "code"));
    expect(code.parent).toBe(top.path);
    expect(code.entries.map((e) => [e.name, e.repo])).toEqual([["api", true], ["node_modules", false]]);
  });

  it("refuses paths outside the home, relative paths, `..` and symlinks that lead out; never lists a symlink as a folder", async () => {
    const home = fakeHome();
    const outside = tmp("onb-outside-");
    symlinkSync(outside, join(home, "escape"));
    symlinkSync(join(home, "code"), join(home, "inner-link"));
    await expect(listDirectory(home, outside)).rejects.toMatchObject({ code: "outside_home" });
    await expect(listDirectory(home, join(home, "escape"))).rejects.toMatchObject({ code: "outside_home" });
    await expect(listDirectory(home, join(home, "code", "..", ".."))).rejects.toMatchObject({ code: "outside_home" });
    await expect(listDirectory(home, "code")).rejects.toMatchObject({ code: "invalid_path" });
    await expect(listDirectory(home, join(home, "nope"))).rejects.toBeInstanceOf(BrowseError);
    expect((await listDirectory(home)).entries.map((e) => e.name)).not.toContain("escape");
    expect((await listDirectory(home)).entries.map((e) => e.name)).not.toContain("inner-link");
  });

  it("caps a huge folder", async () => {
    const home = tmp("onb-big-");
    for (let i = 0; i < 305; i++) mkdirSync(join(home, `d${String(i).padStart(3, "0")}`));
    const l = await listDirectory(home);
    expect(l.entries).toHaveLength(300);
    expect(l.truncated).toBe(true);
  });

  it("suggests repositories in the usual places, two levels deep, skipping node_modules, hidden folders and symlinks", async () => {
    const home = fakeHome();
    const outside = tmp("onb-out-");
    mkdirSync(join(outside, ".git"));
    symlinkSync(outside, join(home, "code", "linked"));
    const found = (await suggestRepos(home)).map((r) => r.name).sort();
    expect(found).toEqual(["api", "site"]);
    expect(await suggestRepos(home, { max: 1 })).toHaveLength(1);
    expect(await suggestRepos(home, { timeoutMs: -1 })).toEqual([]);
  });
});

/** A `tailscale` that answers from files, so a test can change what it says. */
function fakeTailscale(status: unknown, serve: unknown): { bin: string; set: (s: unknown, v: unknown) => void } {
  const dir = tmp("onb-ts-");
  const bin = join(dir, "tailscale");
  writeFileSync(bin, `#!/bin/sh\nif [ "$1" = "serve" ]; then cat "${dir}/serve.json"; else cat "${dir}/status.json"; fi\n`);
  chmodSync(bin, 0o755);
  const set = (s: unknown, v: unknown) => {
    writeFileSync(join(dir, "status.json"), typeof s === "string" ? s : JSON.stringify(s));
    writeFileSync(join(dir, "serve.json"), typeof v === "string" ? v : JSON.stringify(v));
  };
  set(status, serve);
  return { bin, set };
}
const running = { BackendState: "Running", Self: { DNSName: "Pc.tail1234.ts.net." } };
const serving = (port: number, site = "pc.tail1234.ts.net:443") => ({ TCP: { "443": { HTTPS: true } }, Web: { [site]: { Handlers: { "/": { Proxy: `http://127.0.0.1:${port}` } } } } });

describe("looking at Tailscale", () => {
  it("finds nothing when the program is absent, fails or prints garbage", async () => {
    expect((await detectTailscale({ bin: join(tmp("onb-none-"), "tailscale"), port: 7777 })).state).toBe("missing");
    expect((await detectTailscale({ bin: fakeTailscale("not json at all", "").bin, port: 7777 })).state).toBe("missing");
    expect((await detectTailscale({ bin: fakeTailscale("[]", "").bin, port: 7777 })).state).toBe("missing");
  });
  it("tells stopped, connected without sharing, and ready apart", async () => {
    expect((await detectTailscale({ bin: fakeTailscale({ BackendState: "Stopped", Self: {} }, {}).bin, port: 7777 })).state).toBe("stopped");
    expect((await detectTailscale({ bin: fakeTailscale({ BackendState: "Running", Self: { DNSName: "evil.example.com." } }, serving(7777)).bin, port: 7777 })).state).toBe("stopped"); // not a tailnet name
    expect(await detectTailscale({ bin: fakeTailscale(running, {}).bin, port: 7777 })).toEqual({ state: "no_serve", name: "pc.tail1234.ts.net" });
    expect(await detectTailscale({ bin: fakeTailscale(running, "garbage").bin, port: 7777 })).toMatchObject({ state: "no_serve" });
    expect(await detectTailscale({ bin: fakeTailscale(running, serving(9999)).bin, port: 7777 })).toMatchObject({ state: "no_serve" }); // shares something else
    expect(await detectTailscale({ bin: fakeTailscale(running, serving(7777)).bin, port: 7777 })).toEqual({ state: "ready", name: "pc.tail1234.ts.net", url: "https://pc.tail1234.ts.net" });
  });
  it("reads names and served addresses strictly", () => {
    expect(tailnetName("Pc.tail1234.ts.net.")).toBe("pc.tail1234.ts.net");
    expect([tailnetName("example.com"), tailnetName("a b.ts.net"), tailnetName(5), tailnetName("..ts.net")]).toEqual([undefined, undefined, undefined, undefined]);
    expect(servedUrl(serving(7777, "pc.tail1234.ts.net:8443"), "pc.tail1234.ts.net", 7777)).toBe("https://pc.tail1234.ts.net:8443");
    expect(servedUrl(serving(7777, "other.tail1234.ts.net:443"), "pc.tail1234.ts.net", 7777)).toBeUndefined();
    expect(servedUrl({ Web: { "pc.tail1234.ts.net:443": { Handlers: { "/": { Proxy: "http://10.0.0.5:7777" } } } } }, "pc.tail1234.ts.net", 7777)).toBeUndefined();
  });
});

async function start(opts: { bin?: string; publicUrl?: string; home?: string } = {}) {
  const daemon = new Daemon({ home: tmp("onb-daemon-"), port: 0, adapters: [adapter(true), adapter(false)], userHome: opts.home ?? fakeHome(), tailscale: opts.bin ? { bin: opts.bin } : { off: true }, ...(opts.publicUrl ? { publicUrl: opts.publicUrl } : {}) });
  daemons.push(daemon);
  await daemon.start();
  const call = (path: string, init: RequestInit & { bearer?: string } = {}) => {
    const { bearer, ...rest } = init;
    return fetch(`${daemon.url}${path}`, { ...rest, headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...(rest.body ? { "content-type": "application/json" } : {}) } });
  };
  const owner = (path: string, init: RequestInit = {}) => call(path, { ...init, bearer: daemon.token });
  const phone = async () => {
    const { code } = (await (await owner("/api/devices/pairing", { method: "POST" })).json()) as { code: string };
    const { token } = (await (await call("/api/pair", { method: "POST", body: JSON.stringify({ code, name: "P" }) })).json()) as { token: string };
    return (path: string) => call(path, { bearer: token });
  };
  return { daemon, owner, phone };
}
const withHost = (port: number, host: string) =>
  new Promise<number>((resolve) => {
    const req = request({ host: "127.0.0.1", port, path: "/health", headers: { host } }, (res) => (res.resume(), resolve(res.statusCode ?? 0)));
    req.on("error", () => resolve(0));
    req.end();
  });

describe("the setup routes", () => {
  it("lets the owner browse folders and see suggestions, and refuses a paired phone", async () => {
    const { owner, phone } = await start();
    expect(((await (await owner("/api/fs/dirs")).json()) as { entries: { name: string }[] }).entries.map((e) => e.name)).toContain("code");
    expect(((await (await owner("/api/fs/repos")).json()) as { name: string }[]).map((r) => r.name).sort()).toEqual(["api", "site"]);
    expect((await owner("/api/fs/dirs?path=/etc")).status).toBe(400);
    expect((await owner("/api/fs/dirs?path=relative")).status).toBe(400);
    const asPhone = await phone();
    for (const path of ["/api/fs/dirs", "/api/setup/agents", "/api/setup/connect"]) expect((await asPhone(path)).status, path).toBe(403);
    expect(((await (await asPhone("/api/fs/repos")).json()) as { name: string }[]).map((r) => r.name).sort()).toEqual(["api", "site"]); // ADR 0022
  });

  it("lets a paired phone add a repository Manta found, and nothing else (ADR 0022)", async () => {
    const home = tmp("onb-real-");
    for (const p of ["code/api", "Documents/a/b/c/hidden-deep"]) {
      mkdirSync(join(home, p), { recursive: true });
      execFileSync("git", ["init", "-q", join(home, p)]);
    }
    const { daemon, owner } = await start({ home });
    const { code } = (await (await owner("/api/devices/pairing", { method: "POST" })).json()) as { code: string };
    const { token } = (await (await fetch(`${daemon.url}/api/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, name: "P" }) })).json()) as { token: string };
    const add = (path: string) => fetch(`${daemon.url}/api/projects`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ path }) });
    expect((await add(join(home, "Documents/a/b/c/hidden-deep"))).status).toBe(403); // a real repository, but not one Manta found
    expect((await add("/etc")).status).toBe(403);
    expect((await add(join(home, "code/api"))).status).toBe(201);
  });

  it("reports which agent programs answer", async () => {
    const { owner } = await start();
    expect(await (await owner("/api/setup/agents")).json()).toEqual([{ id: "good", ok: true, detail: "1.2.3" }, { id: "bad", ok: false, detail: "spawn bad ENOENT" }]);
  });

  it("builds the phone link and accepts the tailnet name as a Host only once `tailscale serve` shares this port; a random Host stays refused", async () => {
    const ts = fakeTailscale(running, {});
    const { daemon, owner } = await start({ bin: ts.bin });
    const port = Number(new URL(daemon.url).port);
    expect(daemon.publicUrl).toBeUndefined();
    expect(await (await owner("/api/setup/connect?refresh=1")).json()).toMatchObject({ tailscale: "no_serve", name: "pc.tail1234.ts.net", publicUrl: null });
    expect(await withHost(port, "pc.tail1234.ts.net")).toBe(403);

    ts.set(running, serving(port));
    expect(await (await owner("/api/setup/connect?refresh=1")).json()).toMatchObject({ tailscale: "ready", publicUrl: "https://pc.tail1234.ts.net", restart: false });
    expect(((await (await owner("/api/devices/pairing", { method: "POST" })).json()) as { link: string }).link).toMatch(/^https:\/\/pc\.tail1234\.ts\.net\/sign-in\?code=/);
    expect(await withHost(port, "pc.tail1234.ts.net")).toBe(200);
    expect(await withHost(port, "evil.example.com")).toBe(403);
    expect(await withHost(port, "other.tail1234.ts.net")).toBe(403);
  });

  it("keeps an address set by the owner over a detected one", async () => {
    const ts = fakeTailscale(running, {});
    const { daemon, owner } = await start({ bin: ts.bin, publicUrl: "https://mine.example.net" });
    ts.set(running, serving(Number(new URL(daemon.url).port)));
    expect(await (await owner("/api/setup/connect?refresh=1")).json()).toMatchObject({ publicUrl: "https://mine.example.net" });
    expect(await withHost(Number(new URL(daemon.url).port), "pc.tail1234.ts.net")).toBe(403);
  });
});
