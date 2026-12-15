import { existsSync, mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import type { AgentAdapter } from "@manta/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { Daemon } from "../src/index.ts";
import { defaultProjectsDir } from "../src/new-project.ts";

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

const start = async () => {
  const userHome = realpathSync(mkdtempSync(join(tmpdir(), "mantad-home-")));
  const daemon = new Daemon({ home: mkdtempSync(join(tmpdir(), "mantad-new-")), port: 0, adapters: [adapter], userHome });
  daemons.push(daemon);
  await daemon.start();
  const post = (path: string, body: unknown, bearer: string = daemon.token) =>
    fetch(`${daemon.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  return { daemon, userHome, post, get: (path: string) => fetch(`${daemon.url}${path}`, { headers: { authorization: `Bearer ${daemon.token}` } }) };
};

describe("defaultProjectsDir", () => {
  it("uses MANTA_PROJECTS_DIR, else an existing usual folder, else ~/Documents/projects", () => {
    const home = mkdtempSync(join(tmpdir(), "dpd-"));
    expect(defaultProjectsDir(home, {})).toBe(join(home, "Documents", "projects"));
    mkdirSync(join(home, "code"));
    expect(defaultProjectsDir(home, {})).toBe(join(home, "code"));
    expect(defaultProjectsDir(home, { MANTA_PROJECTS_DIR: "/srv/work" })).toBe("/srv/work");
    expect(defaultProjectsDir(home, { MANTA_PROJECTS_DIR: "relative" })).toBe(join(home, "code"));
  });
});

describe("POST /api/projects/create", () => {
  it("makes a git repository with one commit in the default folder and registers it as a project", async () => {
    const { userHome, post, get } = await start();
    const folder = (await (await get("/api/projects/folder")).json()) as { dir: string };
    expect(folder.dir).toBe(join(userHome, "Documents", "projects"));
    const res = await post("/api/projects/create", { name: "my-app" });
    expect(res.status).toBe(201);
    const project = (await res.json()) as { name: string; path: string };
    expect(project.path).toBe(join(userHome, "Documents", "projects", "my-app"));
    expect(execFileSync("git", ["-C", project.path, "rev-list", "--count", "HEAD"]).toString().trim()).toBe("1");
    expect(execFileSync("git", ["-C", project.path, "branch", "--show-current"]).toString().trim()).toBe("main");
    const list = (await (await get("/api/projects")).json()) as Array<{ name: string }>;
    expect(list.map((p) => p.name)).toEqual(["my-app"]);
  });

  it("can use another parent folder inside the home, and refuses odd names, existing folders and places outside the home", async () => {
    const { userHome, post } = await start();
    mkdirSync(join(userHome, "elsewhere"));
    expect((await post("/api/projects/create", { name: "a", parent: join(userHome, "elsewhere") })).status).toBe(201);
    expect(existsSync(join(userHome, "elsewhere", "a", ".git"))).toBe(true);
    expect((await post("/api/projects/create", { name: "a", parent: join(userHome, "elsewhere") })).status).toBe(409);
    for (const name of ["../x", "a/b", ".hidden", "with space", "-flag"]) expect((await post("/api/projects/create", { name })).status).toBe(400);
    const outside = mkdtempSync(join(tmpdir(), "outside-"));
    expect((await post("/api/projects/create", { name: "b", parent: outside })).status).toBe(400);
    expect(existsSync(join(outside, "b"))).toBe(false);
  });

  it("lets a paired phone make one only in the default folder", async () => {
    const { daemon, userHome, post } = await start();
    const code = (await (await post("/api/devices/pairing", {})).json()) as { code: string };
    const paired = (await (await fetch(`${daemon.url}/api/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: code.code, name: "p" }) })).json()) as { token: string };
    expect((await post("/api/projects/create", { name: "nope", parent: join(userHome, "elsewhere") }, paired.token)).status).toBe(403);
    expect(existsSync(join(userHome, "elsewhere", "nope"))).toBe(false);
    const res = await post("/api/projects/create", { name: "Test" }, paired.token);
    expect(res.status).toBe(201);
    expect(((await res.json()) as { name: string }).name).toBe("Test");
    expect((await fetch(`${daemon.url}/api/projects/folder`, { headers: { authorization: `Bearer ${paired.token}` } })).status).toBe(200);
  });
});
