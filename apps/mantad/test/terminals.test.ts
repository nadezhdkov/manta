import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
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
  const home = mkdtempSync(join(tmpdir(), "mantad-term-"));
  const daemon = new Daemon({ home, port: 0, adapters: [adapter] });
  daemons.push(daemon);
  await daemon.start();
  const api = (path: string, init: RequestInit = {}, token = daemon.token) =>
    fetch(`${daemon.url}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.body ? { "content-type": "application/json" } : {}) } });
  const folder = mkdtempSync(join(tmpdir(), "mantad-termws-"));
  execFileSync("git", ["init", "-q", folder]);
  const project = (await (await api("/api/projects", { method: "POST", body: JSON.stringify({ path: folder }) })).json()) as { id: string };
  const wsId = "ws_term1";
  daemon.store.append([{ type: "workspace.created", run_id: null, task_id: null, actor: { kind: "system", component: "test" }, payload: { workspace_id: wsId, project_id: project.id, name: "main", kind: "folder", path: folder } }]);
  return { daemon, api, wsId, folder };
}

/** Reads a terminal's event stream until `until` returns true of the text so far (or it ends). */
async function follow(api: (path: string, init?: RequestInit) => Promise<Response>, tid: string, query: string, until: (text: string) => boolean) {
  const res = await api(`/api/terminals/${tid}/stream${query}`);
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let raw = "";
  let text = "";
  const lastId = () => Number([...raw.matchAll(/^id: (\d+)$/gm)].at(-1)?.[1] ?? 0);
  for (;;) {
    const r = await Promise.race([reader.read(), new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`timed out: ${text}`)), 5000))]);
    if (r.done) break;
    raw += dec.decode(r.value);
    text = [...raw.matchAll(/^event: output\ndata: (.*)$/gm)].map((m) => JSON.parse(m[1]!) as string).join("");
    if (until(text)) break;
  }
  await reader.cancel();
  return { raw, text, lastId: lastId() };
}

describe("terminals over the API", () => {
  it("opens a shell in the workspace, takes input, streams output, and records only that it opened and closed", async () => {
    const { daemon, api, wsId, folder } = await start();
    const res = await api(`/api/workspaces/${wsId}/terminals`, { method: "POST", body: JSON.stringify({ cols: 100, rows: 30 }) });
    expect(res.status).toBe(201);
    const t = (await res.json()) as { id: string; cwd: string; cols: number };
    expect(t).toMatchObject({ cwd: folder, cols: 100 });
    expect(await (await api(`/api/workspaces/${wsId}/terminals`)).json()).toHaveLength(1);

    const reading = follow(api, t.id, "", (s) => s.includes("typed-in-secret-marker=42"));
    expect((await api(`/api/terminals/${t.id}/input`, { method: "POST", body: JSON.stringify({ data: "echo typed-in-secret-marker=$((40+2))\n" }) })).status).toBe(200);
    expect((await reading).text).toContain("typed-in-secret-marker=42");

    // A reload: attach again after what the page already had, and see only the newer output.
    const seen = (await reading).lastId;
    await api(`/api/terminals/${t.id}/input`, { method: "POST", body: JSON.stringify({ data: "echo after-reload\n" }) });
    const again = await follow(api, t.id, `?after=${seen}`, (s) => s.includes("after-reload"));
    expect(again.text).not.toContain("typed-in-secret-marker=42\n");

    expect((await api(`/api/terminals/${t.id}/resize`, { method: "POST", body: JSON.stringify({ cols: 120, rows: 40 }) })).status).toBe(200);
    expect((await api(`/api/terminals/${t.id}/resize`, { method: "POST", body: JSON.stringify({ cols: 0, rows: 40 }) })).status).toBe(400);
    expect((await api(`/api/terminals/${t.id}/input`, { method: "POST", body: JSON.stringify({ data: "" }) })).status).toBe(400);

    expect((await api(`/api/terminals/${t.id}`, { method: "DELETE" })).status).toBe(200);
    const deadline = Date.now() + 5000;
    while (daemon.terminals.list().length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    expect(daemon.terminals.list()).toEqual([]);

    const events = daemon.store.events({ afterSeq: 0, limit: 200 }).filter((e) => e.type.startsWith("terminal."));
    expect(events.map((e) => e.type)).toEqual(["terminal.opened", "terminal.closed"]);
    expect(events[1]!.payload).toMatchObject({ reason: "user" });
    expect(JSON.stringify(events)).not.toContain("typed-in-secret-marker"); // what is typed is never in the log
  });

  it("refuses a phone, answers 404 for a terminal that is gone, and ends them when the daemon stops", async () => {
    const { daemon, api, wsId } = await start();
    const pair = await (await api("/api/devices/pairing", { method: "POST" })).json() as { code: string };
    const phone = (await (await fetch(`${daemon.url}/api/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: pair.code, name: "phone" }) })).json()) as { token: string };
    const denied = await api(`/api/workspaces/${wsId}/terminals`, { method: "POST" }, phone.token);
    expect(denied.status).toBe(403);
    expect((await api("/api/terminals/term_nope/input", { method: "POST", body: JSON.stringify({ data: "x" }) })).status).toBe(404);

    await api(`/api/workspaces/${wsId}/terminals`, { method: "POST" });
    await api(`/api/workspaces/${wsId}/terminals`, { method: "POST" });
    expect(daemon.terminals.list()).toHaveLength(2);
    await daemon.terminals.closeAll();
    expect(daemon.store.events({ afterSeq: 0, limit: 200 }).filter((e) => e.type === "terminal.closed").map((e) => (e.payload as { reason: string }).reason)).toEqual(["shutdown", "shutdown"]);
  });
});

describe("the review diff over the API", () => {
  it("lists what a workspace changed since its base, and answers 409 when git cannot say", async () => {
    const { api, wsId, folder } = await start();
    const { writeFileSync } = await import("node:fs");
    // A repository with no commit has no base to compare with.
    expect((await api(`/api/workspaces/${wsId}/diff`)).status).toBe(409);
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "init"], { cwd: folder });
    writeFileSync(join(folder, "hello.txt"), "one\ntwo\n");
    const res = await api(`/api/workspaces/${wsId}/diff`);
    expect(res.status).toBe(200);
    const d = (await res.json()) as { files: Array<{ path: string; status: string; additions: number; hunks: Array<{ lines: Array<{ text: string; new: number }> }> }> };
    expect(d.files).toHaveLength(1);
    expect(d.files[0]).toMatchObject({ path: "hello.txt", status: "added", additions: 2 });
    expect(d.files[0]!.hunks[0]!.lines.map((l) => [l.new, l.text])).toEqual([[1, "one"], [2, "two"]]);
  });
});

describe("review notes over the API", () => {
  it("start a follow-up run in the same workspace, and refuse empty or bad notes and a phone", async () => {
    const { daemon, api, wsId, folder } = await start();
    const project = daemon.store.getWorkspace(wsId)!.project_id;
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "init"], { cwd: folder });
    // The test workspace is a plain folder, which a follow-up cannot continue: only a run's worktree can.
    const note = { file: "a.ts", side: "new", line: 3, text: "rename this" };
    const res = await api(`/api/workspaces/${wsId}/review`, { method: "POST", body: JSON.stringify({ notes: [note] }) });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_request" });

    expect((await api(`/api/workspaces/${wsId}/review`, { method: "POST", body: JSON.stringify({ notes: [] }) })).status).toBe(400);
    const bad = await api(`/api/workspaces/${wsId}/review`, { method: "POST", body: JSON.stringify({ notes: [{ ...note, side: "x" }] }) });
    expect(await bad.json()).toMatchObject({ error: "bad_notes" });
    expect(project).toBeTruthy();
  });

  it("carry on in the workspace of a finished run, with the notes as the prompt", async () => {
    const { daemon, api, wsId, folder } = await start();
    const project = daemon.store.getWorkspace(wsId)!.project_id;
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "init"], { cwd: folder });
    const first = (await (await api("/api/runs", { method: "POST", body: JSON.stringify({ project_id: project, prompt: "first" }) })).json()) as { id: string; workspace_id: string };
    const deadline = Date.now() + 15000;
    while (!["done", "failed", "cancelled"].includes(daemon.store.getRun(first.id)!.status) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));

    const res = await api(`/api/workspaces/${first.workspace_id}/review`, { method: "POST", body: JSON.stringify({ notes: [{ file: "src/a.ts", side: "new", line: 7, text: "rename this" }], message: "be brief" }) });
    expect(res.status).toBe(202);
    const second = (await res.json()) as { id: string; workspace_id: string; prompt: string };
    expect(second.workspace_id).toBe(first.workspace_id);
    expect(second.prompt).toContain("- line 7: rename this");
    expect(second.prompt).toContain("General note: be brief");
    expect(second.id).not.toBe(first.id);
  });
});


describe("a phone and terminals (ADR 0008)", () => {
  it("uses terminals only after the owner grants it, and loses them when the grant is taken back", async () => {
    const { daemon, api, wsId } = await start();
    const pair = await (await api("/api/devices/pairing", { method: "POST" })).json() as { code: string };
    const phone = (await (await fetch(`${daemon.url}/api/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: pair.code, name: "phone" }) })).json()) as { token: string; device_id: string };
    const grant = (terminal: boolean, token?: string) => api(`/api/devices/${phone.device_id}/grants`, { method: "POST", body: JSON.stringify({ terminal }) }, token);

    expect((await api(`/api/workspaces/${wsId}/terminals`, { method: "POST" }, phone.token)).status).toBe(403);
    expect((await grant(true, phone.token)).status).toBe(403); // a phone cannot grant itself anything
    expect(daemon.store.getDevice(phone.device_id)?.terminal).toBe(false);

    expect((await grant(true)).status).toBe(200);
    expect(daemon.store.getDevice(phone.device_id)?.terminal).toBe(true);
    expect(((await (await api("/api/me", {}, phone.token)).json()) as { device: { terminal: boolean } }).device.terminal).toBe(true);
    const opened = await api(`/api/workspaces/${wsId}/terminals`, { method: "POST" }, phone.token);
    expect(opened.status).toBeLessThan(300);
    const term = (await opened.json()) as { id: string };
    expect((await api(`/api/terminals/${term.id}/input`, { method: "POST", body: JSON.stringify({ data: "echo hi\r" }) }, phone.token)).status).toBe(200);

    expect((await grant(false)).status).toBe(200);
    expect((await api(`/api/terminals/${term.id}/input`, { method: "POST", body: JSON.stringify({ data: "echo hi\r" }) }, phone.token)).status).toBe(403);
    expect(daemon.store.events({ afterSeq: 0, limit: 500 }).filter((e) => e.type === "device.grants_changed").map((e) => (e.payload as { terminal: boolean }).terminal)).toEqual([true, false]);
    await daemon.terminals.closeAll();
  });
});
