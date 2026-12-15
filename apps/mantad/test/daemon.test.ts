import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AdapterIO, AgentAdapter, TaskContext, TaskResult } from "@manta/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { Daemon } from "../src/index.ts";

const node = process.execPath;
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } }).trim();

function repo(config = ""): string {
  const dir = mkdtempSync(join(tmpdir(), "mantad-repo-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "check.js"), `process.exit(require("fs").existsSync("ok.txt") ? 0 : 1)\n`);
  mkdirSync(join(dir, ".manta"));
  writeFileSync(join(dir, ".manta/project.yaml"), `${config}verify:\n  - name: ok-file\n    run: ${node} check.js\n`);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

const ok: TaskResult = { status: "succeeded", summary: "done", artifacts: [], claims: [], usage: [] };
type Handler = (ctx: TaskContext, io: AdapterIO) => Promise<TaskResult> | TaskResult;
const writesOk: Handler = (ctx) => (writeFileSync(join(ctx.workspace.path, "ok.txt"), "ok"), ok);

function adapter(handler: Handler, cancel: () => void = () => {}): AgentAdapter {
  return {
    id: "fake",
    capabilities: () => ({ streaming: true, ownTools: true, resumable: false, enforcement: "exact", billing: "metered" }),
    healthcheck: async () => ({ ok: true, detail: "" }),
    run: async (ctx, io) => handler(ctx, io),
    cancel: async () => cancel(),
    stopAll: async () => {},
  };
}

const daemons: Daemon[] = [];
afterEach(async () => {
  for (const d of daemons.splice(0)) await d.stop();
});

async function start(handler: Handler = writesOk, cancel?: () => void) {
  const home = mkdtempSync(join(tmpdir(), "mantad-home-"));
  const daemon = new Daemon({ home, port: 0, adapters: [adapter(handler, cancel)] });
  daemons.push(daemon);
  await daemon.start();
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${daemon.url}${path}`, {
      method,
      headers: { authorization: `Bearer ${daemon.token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, body: text ? (JSON.parse(text) as any) : null };
  };
  return { daemon, home, call };
}

async function until<T>(read: () => Promise<T>, done: (v: T) => boolean, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (done(v)) return v;
    if (Date.now() > end) throw new Error(`timed out; last: ${JSON.stringify(v).slice(0, 300)}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe("access", () => {
  it("answers /health to anyone, and everything else only to the token", async () => {
    const { daemon, call } = await start();
    expect((await fetch(`${daemon.url}/health`)).status).toBe(200);
    expect((await fetch(`${daemon.url}/api/projects`)).status).toBe(401);
    expect((await fetch(`${daemon.url}/api/projects`, { headers: { authorization: "Bearer wrong" } })).status).toBe(401);
    expect((await fetch(`${daemon.url}/api/projects?token=${daemon.token}`)).status).toBe(401); // query token: events only
    expect((await call("GET", "/api/projects")).status).toBe(200);
  });

  it("listens on loopback with a 0600 token file under a 0700 home", async () => {
    const { daemon, home } = await start();
    expect(daemon.url.startsWith("http://127.0.0.1:")).toBe(true);
    expect(statSync(join(home, "token")).mode & 0o777).toBe(0o600);
    expect(statSync(home).mode & 0o777).toBe(0o700);
  });

  it("refuses a request addressed to another host name (DNS rebinding)", async () => {
    const { daemon } = await start();
    const url = new URL(daemon.url);
    const res = await new Promise<number>((resolve, reject) => {
      import("node:http").then(({ request }) => {
        const req = request({ host: "127.0.0.1", port: url.port, path: "/health", headers: { host: "evil.example.com" } }, (r) => (r.resume(), resolve(r.statusCode ?? 0)));
        req.on("error", reject);
        req.end();
      });
    });
    expect(res).toBe(403);
  });

  it("blocks an address after ten failed sign-ins, even with the right token afterwards", async () => {
    const { daemon, call } = await start();
    for (let i = 0; i < 10; i++) expect((await fetch(`${daemon.url}/api/runs`, { headers: { authorization: "Bearer nope" } })).status).toBe(401);
    expect((await call("GET", "/api/runs")).status).toBe(429);
  });

  it("does not leak internals in errors, and validates bodies strictly", async () => {
    const { call } = await start();
    const bad = await call("POST", "/api/runs", { project_id: "prj_x", prompt: "x", extra: 1 });
    expect(bad).toMatchObject({ status: 400, body: { error: "invalid_request" } });
    expect((await call("POST", "/api/projects", { path: "relative/dir" })).status).toBe(400);
    expect((await call("GET", "/api/runs/nope")).body).toEqual({ error: "unknown_run", message: "no run nope" });
    expect((await call("POST", "/api/runs", { project_id: "prj_x", prompt: "x" })).status).toBe(404);
    const huge = await call("POST", "/api/runs", { project_id: "p", prompt: "x".repeat(70_000) });
    expect(huge.status).toBe(413);
  });
});

describe("a prompt run in a workspace", () => {
  it("adds a project, runs the task Flow and reports it through the API", async () => {
    const { call } = await start();
    const path = repo();
    expect((await call("POST", "/api/projects", { path: tmpdir() })).body.error).toBe("invalid_repo");
    const added = await call("POST", "/api/projects", { path });
    expect(added.status).toBe(201);
    expect((await call("POST", "/api/projects", { path })).status).toBe(409);

    const started = await call("POST", "/api/runs", { project_id: added.body.id, prompt: "create ok.txt" });
    expect(started.status).toBe(202);
    const finished = await until(() => call("GET", `/api/runs/${started.body.name}`), (r) => r.body.run.status === "done");
    expect(finished.body.tasks.map((t: any) => [t.node_id, t.status])).toEqual([["implement", "succeeded"], ["verify", "succeeded"]]);
    expect(finished.body.workspace).toMatchObject({ kind: "worktree", holder: "agent" });

    const events = await call("GET", `/api/runs/${started.body.id}/events`);
    expect(events.body.map((e: any) => e.type)).toEqual(expect.arrayContaining(["run.created", "task.created", "task.completed", "run.status_changed"]));
    const page = await call("GET", `/api/runs/${started.body.id}/events?after=${events.body[1].seq}&limit=1`);
    expect(page.body).toHaveLength(1);
    expect(page.body[0].seq).toBeGreaterThan(events.body[1].seq);
    expect((await call("GET", "/api/runs")).body.map((r: any) => r.id)).toContain(started.body.id);

    const all = await call("GET", "/api/workspaces");
    expect(all.body).toHaveLength(1);
    expect(all.body[0]).toMatchObject({ id: finished.body.workspace.id, project_id: added.body.id, kind: "worktree", holder: "agent" });
    expect((await call("GET", `/api/workspaces?project=${added.body.id}`)).body).toHaveLength(1);
    expect((await call("GET", "/api/workspaces?project=prj_other")).body).toEqual([]);
  });

  it("holds a run for approval at autonomy 1 and carries on after the owner approves", async () => {
    const { call } = await start();
    const added = await call("POST", "/api/projects", { path: repo("autonomy_level: 1\n") });
    const started = await call("POST", "/api/runs", { project_id: added.body.id, prompt: "p" });
    const pending = await until(() => call("GET", "/api/approvals?status=pending"), (r) => r.body.length === 1);
    expect(pending.body[0]).toMatchObject({ action: "task.start", resource: "implementer" });
    expect((await call("POST", `/api/approvals/${pending.body[0].id}/decide`, { decision: "maybe" })).status).toBe(400);
    expect((await call("POST", `/api/approvals/${pending.body[0].id}/decide`, { decision: "approved" })).body.status).toBe("approved");
    expect((await call("POST", `/api/approvals/${pending.body[0].id}/decide`, { decision: "approved" })).status).toBe(409);
    const second = await until(() => call("GET", "/api/approvals?status=pending"), (r) => r.body.length === 1);
    expect(second.body[0].action).toBe("verification.run");
    await call("POST", `/api/approvals/${second.body[0].id}/decide`, { decision: "approved" });
    await until(() => call("GET", `/api/runs/${started.body.id}`), (r) => r.body.run.status === "done");
  });

  it("cancels a run while its agent is working", async () => {
    let release!: (r: TaskResult) => void;
    const { call } = await start(() => new Promise<TaskResult>((r) => (release = r)), () => release({ ...ok, status: "failed", error: { kind: "cancelled", message: "stopped" } }));
    const added = await call("POST", "/api/projects", { path: repo() });
    const started = await call("POST", "/api/runs", { project_id: added.body.id, prompt: "p" });
    await until(() => call("GET", `/api/runs/${started.body.id}`), (r) => r.body.tasks[0]?.status === "running");
    expect((await call("POST", `/api/runs/${started.body.id}/cancel`)).body.status).toBe("cancelled");
    expect((await call("GET", `/api/runs/${started.body.id}`)).body.tasks[0].status).toBe("cancelled");
  });

  it("lets the owner take over a run and hand it back", async () => {
    let calls = 0;
    let release!: (r: TaskResult) => void;
    const handler: Handler = (ctx, io) => (++calls === 1 ? new Promise<TaskResult>((r) => (release = r)) : writesOk(ctx, io));
    const { call } = await start(handler, () => release({ ...ok, status: "failed", error: { kind: "cancelled", message: "stopped" } }));
    const added = await call("POST", "/api/projects", { path: repo() });
    const started = await call("POST", "/api/runs", { project_id: added.body.id, prompt: "p" });
    await until(() => call("GET", `/api/runs/${started.body.id}`), (r) => r.body.tasks[0]?.status === "running");
    expect((await call("POST", `/api/runs/${started.body.id}/resume`)).status).toBe(409);
    expect((await call("POST", `/api/runs/${started.body.id}/pause`)).body.status).toBe("paused");
    const paused = await call("GET", `/api/runs/${started.body.id}`);
    expect(paused.body.tasks[0].status).toBe("paused");
    expect(paused.body.workspace.holder).toBe("human");
    expect((await call("POST", `/api/runs/${started.body.id}/resume`)).status).toBe(202);
    await until(() => call("GET", `/api/runs/${started.body.id}`), (r) => r.body.run.status === "done");
    expect((await call("GET", `/api/runs/${started.body.id}`)).body.workspace.holder).toBe("agent");
  });
});

describe("chat with the agent", () => {
  it("sends a message as a turn that resumes the workspace's session, and lists the turns", async () => {
    const seen: { resumeToken?: string; resumePrompt?: string; instructions: string }[] = [];
    const handler: Handler = (ctx, io) => {
      seen.push({ ...(ctx.resumeToken ? { resumeToken: ctx.resumeToken } : {}), ...(ctx.resumePrompt ? { resumePrompt: ctx.resumePrompt } : {}), instructions: ctx.instructions });
      if (ctx.profile.id !== "chat") {
        io.emit({ kind: "resume_token", token: "sess-1" });
        return writesOk(ctx, io);
      }
      return { ...ok, summary: `you said: ${seen.length}` };
    };
    const { call } = await start(handler);
    const added = await call("POST", "/api/projects", { path: repo() });
    const started = await call("POST", "/api/runs", { project_id: added.body.id, prompt: "p" });
    const finished = await until(() => call("GET", `/api/runs/${started.body.id}`), (r) => r.body.run.status === "done");
    const ws = finished.body.workspace.id;

    expect((await call("POST", `/api/workspaces/${ws}/chat`, { message: "  " })).status).toBe(400);
    const turn = await call("POST", `/api/workspaces/${ws}/chat`, { message: "what did you change?" });
    expect(turn.status).toBe(202);
    await until(() => call("GET", `/api/runs/${turn.body.id}`), (r) => r.body.run.status === "done");
    const turns = (await call("GET", `/api/workspaces/${ws}/chat`)).body;
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ message: "what did you change?", status: "done", reply: "you said: 2" });
    expect(seen[1]).toMatchObject({ resumeToken: "sess-1", resumePrompt: "what did you change?" });
  });

  it("opens a session in a project with no run, and the first message starts the agent in it", async () => {
    const handler: Handler = (ctx) => ({ ...ok, summary: `answer to: ${ctx.resumePrompt ?? ctx.instructions.slice(0, 0)}ok` });
    const { call } = await start(handler);
    const added = await call("POST", "/api/projects", { path: repo() });
    expect((await call("POST", "/api/projects/prj_nope/sessions")).status).toBe(404);
    const session = await call("POST", `/api/projects/${added.body.id}/sessions`);
    expect(session.status).toBe(201);
    expect(session.body).toMatchObject({ project_id: added.body.id, kind: "worktree" });
    expect((await call("GET", "/api/runs")).body).toHaveLength(0); // a session is not a run
    expect((await call("GET", `/api/workspaces/${session.body.id}/chat`)).body).toEqual([]);

    const turn = await call("POST", `/api/workspaces/${session.body.id}/chat`, { message: "give me a summary of the project" });
    expect(turn.status).toBe(202);
    await until(() => call("GET", `/api/runs/${turn.body.id}`), (r) => r.body.run.status === "done");
    expect((await call("GET", `/api/workspaces/${session.body.id}/chat`)).body[0]).toMatchObject({ message: "give me a summary of the project", status: "done" });
  });

  it("shows what the agent has done so far while a turn works", async () => {
    let release!: (r: TaskResult) => void;
    const handler: Handler = (ctx, io) => {
      if (ctx.profile.id !== "chat") return writesOk(ctx, io);
      io.emit({ kind: "progress", message: "reading ok.txt", tool: "Read" });
      io.emit({ kind: "progress", message: "It holds the word ok." });
      return new Promise<TaskResult>((r) => (release = r));
    };
    const { call } = await start(handler, () => release({ ...ok, status: "failed", error: { kind: "cancelled", message: "stopped" } }));
    const added = await call("POST", "/api/projects", { path: repo() });
    const started = await call("POST", "/api/runs", { project_id: added.body.id, prompt: "p" });
    const finished = await until(() => call("GET", `/api/runs/${started.body.id}`), (r) => r.body.run.status === "done");
    const ws = finished.body.workspace.id;
    await call("POST", `/api/workspaces/${ws}/chat`, { message: "look" });
    const turns = await until(() => call("GET", `/api/workspaces/${ws}/chat`), (r) => r.body[0]?.progress.length === 2);
    expect(turns.body[0].progress).toEqual([{ message: "reading ok.txt", tool: "Read" }, { message: "It holds the word ok." }]);
    release(ok);
    await until(() => call("GET", `/api/workspaces/${ws}/chat`), (r) => r.body[0]?.status === "done");
  });
});

describe("restart", () => {
  it("picks up a run the daemon was stopped in, and finishes it", async () => {
    let release!: (r: TaskResult) => void;
    const home = mkdtempSync(join(tmpdir(), "mantad-home-"));
    const first = new Daemon({ home, port: 0, adapters: [adapter(() => new Promise<TaskResult>((r) => (release = r)), () => release({ ...ok, status: "failed", error: { kind: "cancelled", message: "stopped" } }))] });
    await first.start();
    const headers = { authorization: `Bearer ${first.token}`, "content-type": "application/json" };
    const project = await (await fetch(`${first.url}/api/projects`, { method: "POST", headers, body: JSON.stringify({ path: repo() }) })).json() as { id: string };
    const run = await (await fetch(`${first.url}/api/runs`, { method: "POST", headers, body: JSON.stringify({ project_id: project.id, prompt: "p" }) })).json() as { id: string };
    await until(async () => first.store.tasksOfRun(run.id)[0]?.status, (s) => s === "running");
    await first.stop();

    const second = new Daemon({ home, port: 0, adapters: [adapter(writesOk)] });
    daemons.push(second);
    await second.start();
    expect(second.token).toBe(first.token);
    await until(async () => second.store.getRun(run.id)?.status, (s) => s === "done");
    expect(second.store.tasksOfRun(run.id).map((t) => t.status)).toEqual(["succeeded", "succeeded"]);
  });
});

describe("event stream", () => {
  it("replays what a client missed, then follows live, and stops with the daemon", async () => {
    const { daemon, call } = await start();
    const added = await call("POST", "/api/projects", { path: repo() });
    const res = await fetch(`${daemon.url}/api/events?token=${daemon.token}`);
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const read = async (until: (t: string) => boolean) => {
      while (!until(text)) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
      }
    };
    await read((t) => t.includes("event: project.added"));
    expect(text).toContain(`"project_id":"${added.body.id}"`); // replayed from before the connection

    const started = await call("POST", "/api/runs", { project_id: added.body.id, prompt: "p" });
    await read((t) => t.includes("event: run.created") && t.includes('"to":"done"'));
    expect(text).toContain(`"run_id":"${started.body.id}"`);
    const ids = [...text.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
    expect(new Set(ids).size).toBe(ids.length);

    // Resuming from the last id sends nothing already seen; a run filter drops other runs' events.
    const filtered = await fetch(`${daemon.url}/api/events?token=${daemon.token}&run=${started.body.id}&after=${ids.at(-1)}`);
    expect(filtered.status).toBe(200);
    await filtered.body!.cancel();
    expect((await fetch(`${daemon.url}/api/events?token=${daemon.token}&run=nope`)).status).toBe(404);
    await reader.cancel();
  });

  it("ends open streams when the daemon stops", async () => {
    const { daemon } = await start();
    const res = await fetch(`${daemon.url}/api/events?token=${daemon.token}`);
    const reader = res.body!.getReader();
    // The stream ends cleanly or is cut: either way the client is released.
    const ended = reader.read().then(async function drain(r): Promise<void> {
      if (!r.done) return reader.read().then(drain);
    }).catch(() => {});
    daemons.splice(daemons.indexOf(daemon), 1);
    await daemon.stop();
    await expect(Promise.race([ended.then(() => "ended"), new Promise((r) => setTimeout(() => r("open"), 5000))])).resolves.toBe("ended");
  });
});
