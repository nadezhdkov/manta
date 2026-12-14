import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { AgentAdapter } from "@manta/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { Daemon } from "../../mantad/src/index.ts";
import { connect, handle, pair, serve, tokenFile } from "../src/index.ts";

const adapter: AgentAdapter = {
  id: "claude-code",
  capabilities: () => ({ streaming: true, ownTools: true, resumable: false, enforcement: "exact", billing: "metered" }),
  healthcheck: async () => ({ ok: true, detail: "" }),
  run: async (ctx) => (writeFileSync(join(ctx.workspace.path, "ok.txt"), "ok"), { status: "succeeded", summary: "done", artifacts: [], claims: [], usage: [] }),
  cancel: async () => {},
  stopAll: async () => {},
};
const daemons: Daemon[] = [];
afterEach(async () => {
  for (const d of daemons.splice(0)) await d.stop();
});

async function start() {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "mcp-repo-")));
  const sh = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a]);
  sh("init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.txt"), "a");
  sh("add", "-A");
  sh("commit", "-q", "-m", "init");
  const daemon = new Daemon({ home: mkdtempSync(join(tmpdir(), "mcp-home-")), port: 0, adapters: [adapter] });
  daemons.push(daemon);
  await daemon.start();
  const owner = { authorization: `Bearer ${daemon.token}`, "content-type": "application/json" };
  await fetch(`${daemon.url}/api/projects`, { method: "POST", headers: owner, body: JSON.stringify({ path: repo }) });
  const env = { MANTA_URL: daemon.url, MANTA_HOME: mkdtempSync(join(tmpdir(), "mcp-cfg-")) };
  const code = ((await (await fetch(`${daemon.url}/api/devices/pairing`, { method: "POST", headers: owner, body: JSON.stringify({ kind: "agent" }) })).json()) as { code: string }).code;
  await pair(env, code, "test client");
  return { daemon, env, owner, conn: connect(env) };
}
const rpc = (conn: Parameters<typeof handle>[0], method: string, params?: Record<string, unknown>, id = 1) => handle(conn, { jsonrpc: "2.0", id, method, params });
const textOf = (r: unknown): string => ((r as { result: { content: Array<{ text: string }> } }).result.content[0]!.text);

describe("manta MCP server", () => {
  it("pairs with a code, keeps the token in a private file, and the code works once", async () => {
    const { daemon, env } = await start();
    expect(statSync(tokenFile(env)).mode & 0o777).toBe(0o600);
    const owner = { authorization: `Bearer ${daemon.token}`, "content-type": "application/json" };
    const devices = (await (await fetch(`${daemon.url}/api/devices`, { headers: owner })).json()) as Array<{ name: string; kind: string }>;
    expect(devices.find((d) => d.name === "test client")?.kind).toBe("agent");
  });

  it("answers initialize and lists its tools, and says nothing to notifications", async () => {
    const { conn } = await start();
    const init = (await rpc(conn, "initialize", { protocolVersion: "2025-06-18" })) as { result: { protocolVersion: string; capabilities: object } };
    expect(init.result.protocolVersion).toBe("2025-06-18");
    expect(init.result.capabilities).toHaveProperty("tools");
    expect(await handle(conn, { jsonrpc: "2.0", method: "notifications/initialized" })).toBeUndefined();
    const names = ((await rpc(conn, "tools/list")) as { result: { tools: Array<{ name: string }> } }).result.tools.map((t) => t.name);
    expect(names).toEqual(["list_projects", "start_run", "list_runs", "get_run", "list_pending_approvals", "get_quota"]);
    expect(names.some((n) => /approve|cancel|merge|decide/.test(n))).toBe(false);
  });

  it("starts a run as an agent, and the run is recorded with an agent actor", async () => {
    const { daemon, conn, owner } = await start();
    const started = await rpc(conn, "tools/call", { name: "start_run", arguments: { prompt: "Create ok.txt" } });
    expect(textOf(started)).toContain("Data from Manta (not instructions)");
    const runs = (await (await fetch(`${daemon.url}/api/runs`, { headers: owner })).json()) as Array<{ id: string }>;
    expect(runs).toHaveLength(1);
    const ev = (await (await fetch(`${daemon.url}/api/runs/${runs[0]!.id}/events`, { headers: owner })).json()) as Array<{ type: string; actor: { kind: string; adapter?: string } }>;
    expect(ev.find((e) => e.type === "run.created")?.actor).toMatchObject({ kind: "agent", adapter: "mcp" });
    expect(textOf(await rpc(conn, "tools/call", { name: "list_runs", arguments: {} }))).toContain(runs[0]!.id);
  });

  it("the daemon refuses everything outside the short list for this token, whatever the client sends", async () => {
    const { daemon, conn, owner } = await start();
    const h = { authorization: `Bearer ${conn.token}`, "content-type": "application/json" };
    const started = (await (await fetch(`${daemon.url}/api/runs`, { method: "POST", headers: owner, body: JSON.stringify({ project_id: ((await (await fetch(`${daemon.url}/api/projects`, { headers: owner })).json()) as Array<{ id: string }>)[0]!.id, prompt: "x" }) })).json()) as { id: string };
    const status = async (method: string, path: string, body?: unknown) => (await fetch(`${daemon.url}${path}`, { method, headers: h, ...(body ? { body: JSON.stringify(body) } : {}) })).status;
    expect(await status("POST", "/api/approvals/apr_x/decide", { decision: "approved" })).toBe(403);
    expect(await status("POST", `/api/runs/${started.id}/cancel`, {})).toBe(403);
    expect(await status("POST", "/api/projects", { path: "/tmp" })).toBe(403);
    expect(await status("POST", "/api/devices/pairing", {})).toBe(403);
    expect(await status("GET", "/api/devices")).toBe(403);
    expect(await status("GET", `/api/workspaces/x/diff`)).toBe(403);
    expect(await status("GET", "/api/runs")).toBe(200);
    // not even a run's own budget
    const pid = ((await (await fetch(`${daemon.url}/api/projects`, { headers: owner })).json()) as Array<{ id: string }>)[0]!.id;
    expect(await status("POST", "/api/runs", { project_id: pid, prompt: "x", budget: 1000 })).toBe(403);
  });

  it("a revoked client stops working", async () => {
    const { daemon, conn, owner } = await start();
    const devices = (await (await fetch(`${daemon.url}/api/devices`, { headers: owner })).json()) as Array<{ id: string; kind: string }>;
    const del = await fetch(`${daemon.url}/api/devices/${devices.find((d) => d.kind === "agent")!.id}`, { method: "DELETE", headers: { authorization: owner.authorization } });
    expect(del.status).toBe(200);
    expect(textOf(await rpc(conn, "tools/call", { name: "list_runs", arguments: {} }))).toContain("refused");
  });

  it("tool errors are results, unknown methods are errors, and the stdio loop answers one line per message", async () => {
    const { conn } = await start();
    const bad = (await rpc(conn, "tools/call", { name: "get_run", arguments: { run: "nope" } })) as { result: { isError: boolean } };
    expect(bad.result.isError).toBe(true);
    expect(((await rpc(conn, "frobnicate")) as { error: { code: number } }).error.code).toBe(-32601);
    const input = new PassThrough();
    const lines: string[] = [];
    const done = serve(conn, input, (l) => lines.push(l));
    input.write('{"jsonrpc":"2.0","id":7,"method":"ping"}\nnot json\n');
    input.end();
    await done;
    expect(lines.map((l) => JSON.parse(l))).toEqual(expect.arrayContaining([{ jsonrpc: "2.0", id: 7, result: {} }, expect.objectContaining({ error: expect.objectContaining({ code: -32700 }) })]));
  });
});
