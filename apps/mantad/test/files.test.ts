import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAdapter } from "@manta/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { Daemon } from "../src/index.ts";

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
  await Promise.all(daemons.splice(0).map((d) => d.stop()));
});

async function start() {
  const daemon = new Daemon({ home: mkdtempSync(join(tmpdir(), "mantad-files-")), port: 0, adapters: [adapter] });
  daemons.push(daemon);
  await daemon.start();
  const api = (path: string, init: RequestInit = {}, token = daemon.token) =>
    fetch(`${daemon.url}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.body ? { "content-type": "application/json" } : {}) } });
  const folder = mkdtempSync(join(tmpdir(), "mantad-filesws-"));
  execFileSync("git", ["init", "-q", folder]);
  mkdirSync(join(folder, "src"));
  writeFileSync(join(folder, "src", "a.ts"), "export const a = 1;\n");
  writeFileSync(join(folder, ".env"), "TOKEN=hunter2\n");
  const project = (await (await api("/api/projects", { method: "POST", body: JSON.stringify({ path: folder }) })).json()) as { id: string };
  const wsId = "ws_files1";
  daemon.store.append([{ type: "workspace.created", run_id: null, task_id: null, actor: { kind: "system", component: "test" }, payload: { workspace_id: wsId, project_id: project.id, name: "main", kind: "folder", path: folder } }]);
  const pair = (await (await api("/api/devices/pairing", { method: "POST" })).json()) as { code: string };
  const phone = (await (await fetch(`${daemon.url}/api/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: pair.code, name: "phone" }) })).json()) as { token: string; device_id: string };
  const grant = (body: object) => api(`/api/devices/${phone.device_id}/grants`, { method: "POST", body: JSON.stringify(body) });
  const takeOver = () => daemon.store.append([{ type: "workspace.handoff", run_id: null, task_id: null, actor: { kind: "user", via: "cli" }, payload: { workspace_id: wsId, to: "human" } }]);
  return { daemon, api, wsId, folder, phone, grant, takeOver };
}

describe("reading files over the API", () => {
  it("lets a phone browse and read, hides secrets from it only, and refuses traversal", async () => {
    const { api, wsId, phone } = await start();
    const root = (await (await api(`/api/workspaces/${wsId}/files`, {}, phone.token)).json()) as { entries: { name: string; kind: string; hidden?: string }[] };
    expect(root.entries.map((e) => e.name)).toEqual(["src", ".env"]);
    expect(root.entries.find((e) => e.name === ".env")?.hidden).toBe("secret");
    const file = (await (await api(`/api/workspaces/${wsId}/file?path=src/a.ts`, {}, phone.token)).json()) as { text: string; version: string };
    expect(file.text).toBe("export const a = 1;\n");

    const hidden = await api(`/api/workspaces/${wsId}/file?path=.env`, {}, phone.token);
    expect(hidden.status).toBe(403);
    expect(JSON.stringify(await hidden.json())).not.toContain("hunter2");
    expect(((await (await api(`/api/workspaces/${wsId}/file?path=.env`)).json()) as { text: string }).text).toContain("hunter2"); // the owner's computer is not restricted

    for (const bad of ["../x", "/etc/passwd", "src/../../x", ".git/config"]) expect((await api(`/api/workspaces/${wsId}/file?path=${encodeURIComponent(bad)}`, {}, phone.token)).status, bad).toBe(400);
    expect((await api(`/api/workspaces/ws_nope/files`, {}, phone.token)).status).toBe(404);
    expect((await api(`/api/workspaces/${wsId}/file?path=src/missing.ts`, {}, phone.token)).status).toBe(404);
  });
});

describe("a phone and file edits (ADR 0008, proposed amendment)", () => {
  const put = (api: Awaited<ReturnType<typeof start>>["api"], wsId: string, body: object, token?: string) => api(`/api/workspaces/${wsId}/file`, { method: "PUT", body: JSON.stringify(body) }, token);

  it("edits only after the owner's grant and only in a workspace the owner holds, and records no content", async () => {
    const { daemon, api, wsId, folder, phone, grant, takeOver } = await start();
    const read = async () => (await (await api(`/api/workspaces/${wsId}/file?path=src/a.ts`, {}, phone.token)).json()) as { version: string };
    const edit = async (text: string, version?: string) => put(api, wsId, { path: "src/a.ts", text, version: version ?? (await read()).version }, phone.token);

    expect((await edit("secret-new-text\n")).status).toBe(403); // no grant
    expect(readFileSync(join(folder, "src", "a.ts"), "utf8")).toBe("export const a = 1;\n");
    expect((await api(`/api/devices/${phone.device_id}/grants`, { method: "POST", body: JSON.stringify({ edit: true }) }, phone.token)).status).toBe(403); // a phone cannot grant itself

    expect((await grant({ edit: true })).status).toBe(200);
    const device = daemon.store.getDevice(phone.device_id)!;
    expect(device).toMatchObject({ edit: true, terminal: false }); // the other grant is left alone
    expect(((await (await api("/api/me", {}, phone.token)).json()) as { device: { edit: boolean } }).device.edit).toBe(true);

    const held = await edit("secret-new-text\n");
    expect(held.status).toBe(409); // an agent holds the workspace
    expect(((await held.json()) as { error: string }).error).toBe("not_held");

    takeOver();
    const ok = await edit("secret-new-text\n");
    expect(ok.status).toBe(200);
    expect(readFileSync(join(folder, "src", "a.ts"), "utf8")).toBe("secret-new-text\n");

    const ev = daemon.store.events({ afterSeq: 0, limit: 500 }).filter((e) => e.type === "workspace.file_edited");
    expect(ev).toHaveLength(1);
    expect(ev[0]!.payload).toEqual({ workspace_id: wsId, path: "src/a.ts", bytes: 16, previous_bytes: 20 });
    expect(ev[0]!.actor).toMatchObject({ kind: "user", via: "mobile", device_id: phone.device_id });
    expect(JSON.stringify(daemon.store.events({ afterSeq: 0, limit: 500 }))).not.toContain("secret-new-text");

    expect((await edit("stale\n", "0000000000000000")).status).toBe(409); // the version it read is not the file's
    expect((await put(api, wsId, { path: ".env", text: "x", version: "v" }, phone.token)).status).toBe(403);
    expect((await put(api, wsId, { path: "../x", text: "x", version: "v" }, phone.token)).status).toBe(400);
    expect((await put(api, wsId, { path: "src/new.ts", text: "x", version: "v" }, phone.token)).status).toBe(404);

    expect((await grant({ edit: false })).status).toBe(200);
    expect((await edit("again\n")).status).toBe(403); // taken back
    expect(daemon.store.events({ afterSeq: 0, limit: 500 }).filter((e) => e.type === "device.grants_changed").map((e) => (e.payload as { edit?: boolean }).edit)).toEqual([true, false]);
  });

  it("lets the owner's computer edit too, but still not under a running agent, and a bad grant body is refused", async () => {
    const { api, wsId, grant, takeOver } = await start();
    const v = (await (await api(`/api/workspaces/${wsId}/file?path=src/a.ts`)).json()) as { version: string };
    expect((await put(api, wsId, { path: "src/a.ts", text: "x\n", version: v.version })).status).toBe(409);
    takeOver();
    expect((await put(api, wsId, { path: "src/a.ts", text: "x\n", version: v.version })).status).toBe(200);
    expect((await grant({})).status).toBe(400);
    expect((await grant({ edit: "yes" })).status).toBe(400);
  });
});

describe("creating, moving and deleting files, and finding them (E3 of the own editor)", () => {
  const post = (api: Awaited<ReturnType<typeof start>>["api"], url: string, body: object, token?: string) => api(url, { method: "POST", body: JSON.stringify(body) }, token);

  it("is the owner's at a computer, in a workspace the owner holds, and each change is an event without content", async () => {
    const { daemon, api, wsId, folder, takeOver } = await start();
    expect((await post(api, `/api/workspaces/${wsId}/files`, { path: "src/new.ts", kind: "file" })).status).toBe(409); // an agent holds it
    takeOver();

    const made = await post(api, `/api/workspaces/${wsId}/files`, { path: "src/new.ts", kind: "file" });
    expect(made.status).toBe(201);
    expect(readFileSync(join(folder, "src", "new.ts"), "utf8")).toBe("");
    expect((await post(api, `/api/workspaces/${wsId}/files`, { path: "src/new.ts", kind: "file" })).status).toBe(409); // never replaces
    expect((await post(api, `/api/workspaces/${wsId}/files`, { path: "../x", kind: "file" })).status).toBe(400);

    expect((await post(api, `/api/workspaces/${wsId}/files/move`, { from: "src/new.ts", to: "src/lib/moved.ts" })).status).toBe(200);
    expect(existsSync(join(folder, "src", "lib", "moved.ts"))).toBe(true);
    expect((await post(api, `/api/workspaces/${wsId}/files/move`, { from: "src/lib/moved.ts", to: "src/a.ts" })).status).toBe(409);
    expect((await post(api, `/api/workspaces/${wsId}/files/move`, { from: "nope", to: "x" })).status).toBe(404);

    expect((await api(`/api/workspaces/${wsId}/file?path=src/lib`, { method: "DELETE" })).status).toBe(200);
    expect(existsSync(join(folder, "src", "lib"))).toBe(false);
    expect((await api(`/api/workspaces/${wsId}/file?path=src/lib`, { method: "DELETE" })).status).toBe(404);
    expect((await api(`/api/workspaces/${wsId}/file?path=.git`, { method: "DELETE" })).status).toBe(400);

    const ev = daemon.store.events({ afterSeq: 0, limit: 500 }).filter((e) => e.type.startsWith("workspace.file_") && e.type !== "workspace.file_edited");
    expect(ev.map((e) => e.type)).toEqual(["workspace.file_created", "workspace.file_renamed", "workspace.file_deleted"]);
    expect(ev[1]!.payload).toEqual({ workspace_id: wsId, from: "src/new.ts", to: "src/lib/moved.ts" });
  });

  it("is refused to a phone, even one that may edit text", async () => {
    const { api, wsId, phone, grant, takeOver, folder } = await start();
    takeOver();
    await grant({ edit: true });
    expect((await post(api, `/api/workspaces/${wsId}/files`, { path: "x.ts", kind: "file" }, phone.token)).status).toBe(403);
    expect((await post(api, `/api/workspaces/${wsId}/files/move`, { from: "src/a.ts", to: "b.ts" }, phone.token)).status).toBe(403);
    expect((await api(`/api/workspaces/${wsId}/file?path=src/a.ts`, { method: "DELETE" }, phone.token)).status).toBe(403);
    expect(existsSync(join(folder, "src", "a.ts"))).toBe(true);
    expect(existsSync(join(folder, "x.ts"))).toBe(false);
  });

  it("lists paths and searches text, keeping secrets from a phone", async () => {
    const { api, wsId, phone } = await start();
    const paths = (await (await api(`/api/workspaces/${wsId}/paths`)).json()) as { paths: string[] };
    expect(paths.paths).toEqual([".env", "src/a.ts"]);
    expect(((await (await api(`/api/workspaces/${wsId}/paths`, {}, phone.token)).json()) as { paths: string[] }).paths).toEqual(["src/a.ts"]);
    const hit = (await (await api(`/api/workspaces/${wsId}/search?q=${encodeURIComponent("CONST A")}`)).json()) as { hits: { path: string; line: number }[] };
    expect(hit.hits).toEqual([{ path: "src/a.ts", line: 1, text: "export const a = 1;" }]);
    const secret = (q: string, token?: string) => api(`/api/workspaces/${wsId}/search?q=${q}`, {}, token).then((r) => r.json() as Promise<{ hits: unknown[] }>);
    expect((await secret("hunter2")).hits).toHaveLength(1);
    expect((await secret("hunter2", phone.token)).hits).toHaveLength(0);
    expect((await api(`/api/workspaces/${wsId}/search?q=`)).status).toBe(400);
    expect((await api(`/api/workspaces/${wsId}/search?q=x`, {}, "wrong-token")).status).toBe(401);
  });

  it("searches by regular expression and whole word, refuses a bad pattern, and gives an older version of a file", async () => {
    const { api, wsId, phone } = await start();
    const hits = async (q: string) => ((await (await api(`/api/workspaces/${wsId}/search?q=${encodeURIComponent(q)}`)).json()) as { hits: unknown[] }).hits.length;
    expect(await hits("export")).toBe(1);
    expect(await hits("expor[t]&regex=1")).toBe(0); // encoded into the query text itself: no switch
    const r = await api(`/api/workspaces/${wsId}/search?q=${encodeURIComponent("exp.rt")}&regex=1`);
    expect(((await r.json()) as { hits: unknown[] }).hits).toHaveLength(1);
    expect((await api(`/api/workspaces/${wsId}/search?q=${encodeURIComponent("(oops")}&regex=1`)).status).toBe(400);
    expect((await api(`/api/workspaces/${wsId}/history?path=src/a.ts&rev=${"a".repeat(40)}&content=1`)).status).toBe(404);
    expect((await api(`/api/workspaces/${wsId}/history?path=.env&rev=${"a".repeat(40)}&content=1`, {}, phone.token)).status).toBe(403);
  });

  it("gives a file's history read-only, takes only a commit id, and keeps a secret's history from a phone", async () => {
    const { api, wsId, phone } = await start();
    const ok = await api(`/api/workspaces/${wsId}/history?path=src/a.ts`);
    expect(ok.status).toBe(200);
    expect(Array.isArray(((await ok.json()) as { commits: unknown[] }).commits)).toBe(true);
    expect((await api(`/api/workspaces/${wsId}/history?path=src/a.ts&rev=--output%3D/tmp/x`)).status).toBe(400);
    expect((await api(`/api/workspaces/${wsId}/history?path=../x`)).status).toBe(400);
    expect((await api(`/api/workspaces/${wsId}/history?path=.env`, {}, phone.token)).status).not.toBe(200);
    expect((await api(`/api/workspaces/${wsId}/history?path=src/a.ts`, {}, "wrong-token")).status).toBe(401);
  });
});

describe("the language server through the API (E5)", () => {
  const lsp = (api: Awaited<ReturnType<typeof start>>["api"], wsId: string, body: object, token?: string) => api(`/api/workspaces/${wsId}/lsp`, { method: "POST", body: JSON.stringify(body) }, token);

  it("answers the owner with workspace-relative data, records start and stop, and is refused to a phone", async () => {
    const { api, wsId, phone, daemon } = await start();
    expect((await lsp(api, wsId, { op: "open", path: "src/a.ts", text: "export const a: number = 'x';\n" })).status).toBe(200);
    const d = (await (await lsp(api, wsId, { op: "diagnostics", path: "src/a.ts" })).json()) as { items: Array<{ severity: string; message: string }> };
    expect(d.items.some((i) => i.severity === "error" && /not assignable/i.test(i.message))).toBe(true);
    expect((await lsp(api, wsId, { op: "hover", path: "src/a.ts", line: 0, character: 14 })).status).toBe(200);
    expect((await lsp(api, wsId, { op: "diagnostics", path: "src/a.ts" }, phone.token)).status).toBe(403);
    expect((await lsp(api, wsId, { op: "diagnostics", path: "src/a.ts" }, "wrong")).status).toBe(401);
    await daemon.lsp.stopAll();
    const types = daemon.store.events().map((e) => e.type).filter((t) => t.startsWith("lsp."));
    expect(types).toEqual(["lsp.started", "lsp.stopped"]);
  }, 60_000);

  it("refuses paths outside the workspace, other languages, bad positions and unknown operations", async () => {
    const { api, wsId } = await start();
    expect((await lsp(api, wsId, { op: "diagnostics", path: "../x.ts" })).status).toBe(400);
    expect((await lsp(api, wsId, { op: "diagnostics", path: "/etc/passwd" })).status).toBe(400);
    expect((await lsp(api, wsId, { op: "open", path: "a.py", text: "" })).status).toBe(415);
    expect((await lsp(api, wsId, { op: "hover", path: "src/a.ts", line: -1, character: 0 })).status).toBe(400);
    expect((await lsp(api, wsId, { op: "hover", path: "src/a.ts", line: "1", character: 0 })).status).toBe(400);
    expect((await lsp(api, wsId, { op: "rm -rf", path: "src/a.ts" })).status).toBe(400);
    expect((await lsp(api, wsId, { op: "open", path: "src/a.ts" })).status).toBe(400);
  }, 60_000);
});
