import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentRuntime } from "@manta/agent-runtime";
import type { Actor, AdapterIO, AgentAdapter, TaskContext, TaskResult } from "@manta/contracts";
import { EventStore } from "@manta/event-store";
import { parseFlow } from "@manta/flow-engine";
import { PolicyEngine } from "@manta/policy";
import { describe, expect, it } from "vitest";
import { Orchestrator, OrchestratorError } from "../src/index.ts";

const user: Actor = { kind: "user", via: "cli" };
const node = process.execPath;
const flow = parseFlow(readFileSync(new URL("../../../flows/task.yaml", import.meta.url), "utf8"), "flows/task.yaml");

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } }).trim();

/** A repository whose one check passes once `ok.txt` exists. `config` is the text of `.manta/project.yaml`. */
function repo(config: string | null = `verify:\n  - name: ok-file\n    run: ${node} check.js\n    required: true\n`): string {
  const dir = mkdtempSync(join(tmpdir(), "manta-orch-repo-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "check.js"), `process.exit(require("fs").existsSync("ok.txt") ? 0 : 1)\n`);
  writeFileSync(join(dir, "setup.js"), `require("fs").writeFileSync("setup-ran.txt", "x")\n`);
  if (config !== null) {
    mkdirSync(join(dir, ".manta"));
    writeFileSync(join(dir, ".manta/project.yaml"), config);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

type Handler = (ctx: TaskContext, io: AdapterIO, call: number) => Promise<TaskResult> | TaskResult;
const ok: TaskResult = { status: "succeeded", summary: "done", artifacts: [], claims: [], usage: [] };
const writesOk: Handler = (ctx) => (writeFileSync(join(ctx.workspace.path, "ok.txt"), "ok"), ok);

function fakeAdapter(handler: Handler, cancel: (id: string) => Promise<void> = async () => {}): { adapter: AgentAdapter; contexts: TaskContext[] } {
  const contexts: TaskContext[] = [];
  return {
    contexts,
    adapter: {
      id: "fake",
      capabilities: () => ({ streaming: true, ownTools: true, resumable: true, enforcement: "exact", billing: "metered" }),
      healthcheck: async () => ({ ok: true, detail: "" }),
      run: async (ctx, io) => handler(ctx, io, contexts.push(ctx)),
      cancel,
      stopAll: async () => {},
    },
  };
}

function setup(handler: Handler, repoPath = repo(), opts: { cancel?: (id: string) => Promise<void>; quotaWait?: { marginMs?: number; maxMs?: number; maxWaits?: number }; autonomy?: number; extraFlows?: Array<[string, typeof flow]> } = {}) {
  const store = new EventStore(":memory:");
  const { adapter, contexts } = fakeAdapter(handler, opts.cancel);
  const policy = new PolicyEngine();
  const make = () =>
    new Orchestrator({
      store,
      runtime: new AgentRuntime({ adapters: new Map([[adapter.id, adapter]]), publish: (e) => void store.append([e]) }),
      policy,
      flows: new Map([["task", flow], ...(opts.extraFlows ?? [])]),
      adapters: ["fake"],
      defaultAdapter: "fake",
      home: mkdtempSync(join(tmpdir(), "manta-orch-home-")),
      verifyTimeoutMs: 10_000,
      ...(opts.quotaWait ? { quotaWait: opts.quotaWait } : {}),
      ...(opts.autonomy !== undefined ? { defaultAutonomy: opts.autonomy } : {}),
    });
  store.append([{ type: "project.added", run_id: null, task_id: null, actor: user, payload: { project_id: "prj_1", name: "demo", repo: null, path: repoPath } }]);
  return { store, orch: make(), make, contexts, repoPath };
}

const request = { project_id: "prj_1", prompt: "create ok.txt" };
const types = (store: EventStore, runId: string) => store.events({ runId }).map((e) => e.type);

describe("a follow-up run in an existing workspace", () => {
  it("continues in the same worktree, keeps the original base, and hands the agent the new prompt", async () => {
    const { store, orch, contexts } = setup(writesOk);
    const first = await orch.startRun(request, user);
    await orch.drive(first.id);
    const ws = store.getWorkspace(first.workspace_id)!;

    const second = await orch.startRun({ ...request, prompt: "address the review notes", workspace_id: ws.id }, user);
    expect(second.workspace_id).toBe(ws.id); // no new worktree
    expect(store.events({}).filter((e) => e.type === "workspace.created")).toHaveLength(1);
    await orch.drive(second.id);
    expect(store.getRun(second.id)?.status).toBe("done");
    expect(contexts.at(-1)?.workspace.path).toBe(ws.path);
    expect(contexts.at(-1)?.instructions).toContain("address the review notes");
    expect(store.getWorkspace(ws.id)?.base_commit).toBe(ws.base_commit);
  });

  it("refuses a workspace that is busy, unknown, or of another project", async () => {
    const { store, orch } = setup(writesOk);
    const first = await orch.startRun(request, user); // created, not finished: the workspace is in use
    await expect(orch.startRun({ ...request, workspace_id: first.workspace_id }, user)).rejects.toMatchObject({ code: "workspace_busy" });
    await expect(orch.startRun({ ...request, workspace_id: "ws_nope" }, user)).rejects.toMatchObject({ code: "unknown_workspace" });
    store.append([{ type: "project.added", run_id: null, task_id: null, actor: user, payload: { project_id: "prj_2", name: "other", repo: null, path: repo() } }]);
    await expect(orch.startRun({ project_id: "prj_2", prompt: "x", workspace_id: first.workspace_id }, user)).rejects.toMatchObject({ code: "unknown_workspace" });
  });
});

describe("a run of the task Flow", () => {
  it("creates a workspace, runs the agent, verifies and finishes", async () => {
    const { store, orch, contexts } = setup(writesOk);
    const run = await orch.startRun(request, user);
    expect(run).toMatchObject({ status: "created", flow_name: "task", autonomy_level: 2, adapter: "fake" });
    const ws = store.getWorkspace(run.workspace_id)!;
    expect(ws).toMatchObject({ kind: "worktree", branch: expect.stringMatching(/^manta\/run_.*\/task$/) });
    expect(existsSync(join(ws.path, "check.js"))).toBe(true);

    await orch.drive(run.id);
    expect(store.getRun(run.id)).toMatchObject({ status: "done", ended_at: expect.any(String) });
    const tasks = store.tasksOfRun(run.id);
    expect(tasks.map((t) => [t.node_id, t.status, t.iteration])).toEqual([["implement", "succeeded", 1], ["verify", "succeeded", 1]]);
    expect(tasks[0]?.outputs).toMatchObject({ summary: "done", changed_files: ["ok.txt"] });
    expect(tasks[1]?.outputs).toMatchObject({ passed: true, blocking_failures: [] });
    // The agent got the prompt as data, the project's commands, and a workspace on a manta/* branch.
    expect(contexts[0]?.instructions).toContain("<task>\ncreate ok.txt\n</task>");
    expect(contexts[0]?.workspace.branch.startsWith("manta/")).toBe(true);
    expect(contexts[0]?.tools).toMatchObject({ editFiles: true, network: false });
    expect(types(store, run.id)).toEqual(expect.arrayContaining(["run.created", "task.created", "task.completed", "run.status_changed"]));
    expect(store.verifyChain().ok).toBe(true);
  });

  it("feeds a failed verification back to the agent and tries again", async () => {
    const { store, orch, contexts } = setup((ctx, _io, call) => (call === 2 ? writesOk(ctx, _io, call) : ok));
    const run = await orch.startRun(request, user);
    await orch.drive(run.id);
    expect(store.getRun(run.id)?.status).toBe("done");
    expect(store.tasksOfRun(run.id).map((t) => [t.node_id, t.iteration, t.outputs?.passed ?? null])).toEqual([["implement", 1, null], ["verify", 1, false], ["implement", 2, null], ["verify", 2, true]]);
    expect(contexts[1]?.instructions).toContain("ok-file");
    expect(contexts[1]?.instructions).toContain('<input name="previous_failures">');
  });

  it("does not call a run done when the agent changed nothing and said nothing, even if the checks pass", async () => {
    // No verify commands: the checks cannot fail, so only "nothing changed" can stop the run from ending as done.
    const { store, orch, contexts } = setup(() => ({ ...ok, summary: "" }), repo(null));
    const run = await orch.startRun(request, user);
    await orch.drive(run.id);
    expect(store.getRun(run.id)?.status).toBe("failed");
    const verifications = store.tasksOfRun(run.id).filter((t) => t.node_id === "verify");
    expect(verifications).toHaveLength(3);
    expect(verifications[0]?.outputs).toMatchObject({ passed: false, blocking_failures: [expect.stringContaining("nothing changed")] });
    expect(contexts[1]?.instructions).toContain("nothing changed"); // the agent is told, like for any failed check
  });

  it("ends done when the agent changed nothing but answered, as for a question, and says so in a warning", async () => {
    const { store, orch, contexts } = setup(() => ({ ...ok, summary: "A summary of the project." }), repo(null));
    const run = await orch.startRun(request, user);
    await orch.drive(run.id);
    expect(store.getRun(run.id)?.status).toBe("done");
    expect(contexts).toHaveLength(1); // no fix loop
    expect(store.tasksOfRun(run.id).find((t) => t.node_id === "verify")?.outputs).toMatchObject({
      passed: true,
      blocking_failures: [],
      answer_only: true,
      warnings: expect.arrayContaining([expect.stringContaining("no file changed")]),
    });
  });

  it("finishes done when the agent changed something and there is no check to fail", async () => {
    const { store, orch } = setup(writesOk, repo(null));
    const run = await orch.startRun(request, user);
    await orch.drive(run.id);
    expect(store.getRun(run.id)?.status).toBe("done");
    expect(store.tasksOfRun(run.id).find((t) => t.node_id === "verify")?.outputs).toMatchObject({ passed: true, blocking_failures: [] });
  });

  it("fails the run when the fix loop is exhausted", async () => {
    const { store, orch } = setup(() => ok);
    const run = await orch.startRun(request, user);
    await orch.drive(run.id);
    expect(store.getRun(run.id)?.status).toBe("failed");
    expect(store.tasksOfRun(run.id).filter((t) => t.node_id === "implement")).toHaveLength(3);
    expect(store.events({ runId: run.id }).at(-1)).toMatchObject({ type: "run.status_changed", payload: { to: "failed", reason: expect.stringContaining("stopped after 3 iteration") } });
  });

  it("retries a transient failure once, resuming the agent's session", async () => {
    const { store, orch, contexts } = setup((ctx, io, call) => {
      if (call > 1) return writesOk(ctx, io, call);
      io.emit({ kind: "resume_token", token: "sess-1" });
      return { ...ok, status: "failed", error: { kind: "transient", message: "network blip" } };
    });
    const run = await orch.startRun(request, user);
    await orch.drive(run.id);
    expect(store.getRun(run.id)?.status).toBe("done");
    expect(contexts.map((c) => [c.attempt, c.resumeToken])).toEqual([[1, undefined], [2, "sess-1"]]);
    expect(store.tasksOfRun(run.id)[0]).toMatchObject({ status: "succeeded", attempt: 2 });
  });

  it("waits for the plan limit to reset, then runs the task again and finishes the run", async () => {
    const limited = (ms: number): TaskResult => ({ ...ok, status: "failed", error: { kind: "rate_limited", message: "limit reached", retry_at: new Date(Date.now() + ms).toISOString() } });
    const { store, orch, contexts } = setup((ctx, io, call) => (call === 1 ? limited(400) : writesOk(ctx, io, call)), repo(), { quotaWait: { marginMs: 0 } });
    const run = await orch.startRun(request, user);
    const started = Date.now();
    await orch.drive(run.id);
    expect(Date.now() - started).toBeGreaterThanOrEqual(350); // it really waited
    expect(contexts).toHaveLength(2);
    expect(store.getRun(run.id)?.status).toBe("done");
    expect(store.tasksOfRun(run.id)[0]).toMatchObject({ status: "succeeded", rate_limit_waits: 1 });
    const waiting = store.events({ runId: run.id }).find((e) => e.type === "task.status_changed" && (e.payload as { not_before?: string }).not_before);
    expect((waiting!.payload as { reason: string }).reason).toContain("waiting for it to reset");
  });

  it("does not wait for a reset further away than the limit, or more than the allowed number of times", async () => {
    const far = setup(() => ({ ...ok, status: "failed", error: { kind: "rate_limited", message: "weekly limit", retry_at: new Date(Date.now() + 5 * 86_400_000).toISOString() } }));
    const r1 = await far.orch.startRun(request, user);
    await far.orch.drive(r1.id);
    expect(far.contexts).toHaveLength(1);
    expect(far.store.getRun(r1.id)?.status).toBe("failed");
    const again = setup(() => ({ ...ok, status: "failed", error: { kind: "rate_limited", message: "limit", retry_at: new Date(Date.now() + 50).toISOString() } }), repo(), { quotaWait: { marginMs: 0, maxWaits: 2 } });
    const r2 = await again.orch.startRun(request, user);
    await again.orch.drive(r2.id);
    expect(again.contexts).toHaveLength(3); // the first try and two waits, then it gives up
    expect(again.store.getRun(r2.id)?.status).toBe("failed");
  });

  it("stops waiting at once when the run is cancelled", async () => {
    const { store, orch } = setup(() => ({ ...ok, status: "failed", error: { kind: "rate_limited", message: "limit", retry_at: new Date(Date.now() + 60_000).toISOString() } }));
    const run = await orch.startRun(request, user);
    const driving = orch.drive(run.id);
    await new Promise((r) => setTimeout(r, 400));
    await orch.cancel(run.id, user);
    await driving;
    expect(store.getRun(run.id)?.status).toBe("cancelled");
  });

  it("does not retry a fatal failure, and fails the run", async () => {
    const { store, orch, contexts } = setup(() => ({ ...ok, status: "failed", error: { kind: "fatal", message: "bad" } }));
    const run = await orch.startRun(request, user);
    await orch.drive(run.id);
    expect(contexts).toHaveLength(1);
    expect(store.getRun(run.id)?.status).toBe("failed");
    expect(store.tasksOfRun(run.id)[0]).toMatchObject({ status: "failed", error: "fatal: bad" });
  });

  it("stops with budget_exceeded when the run has spent its budget", async () => {
    const { store, orch, contexts } = setup(() => ({ ...ok, usage: [{ model: "m", tokens_in: 1, tokens_out: 1, cached_tokens: 0, cost: 3 }] }));
    const run = await orch.startRun({ ...request, budget: 2 }, user);
    await orch.drive(run.id);
    expect(contexts).toHaveLength(1);
    expect(store.getRun(run.id)).toMatchObject({ status: "budget_exceeded", cost_total: 3 });
  });

  it("cancels a running agent at once", async () => {
    let release!: (r: TaskResult) => void;
    const { store, orch } = setup(() => new Promise<TaskResult>((resolve) => (release = resolve)), repo(), { cancel: async () => release({ ...ok, status: "failed", error: { kind: "cancelled", message: "stopped" } }) });
    const run = await orch.startRun(request, user);
    const driving = orch.drive(run.id);
    await vi_waitFor(() => store.tasksOfRun(run.id)[0]?.status === "running");
    await expect(orch.cancel(run.id, { kind: "agent", profile: "implementer", adapter: "fake" })).rejects.toThrow(/only the owner/);
    await orch.cancel(run.id, user);
    await driving;
    expect(store.getRun(run.id)?.status).toBe("cancelled");
    expect(store.tasksOfRun(run.id).map((t) => t.status)).toEqual(["cancelled"]);
  });

  it("pauses a running agent for a take-over and carries on when it is handed back", async () => {
    let release!: (r: TaskResult) => void;
    let calls = 0;
    const handler: Handler = (ctx, io, call) => (++calls === 1 ? new Promise<TaskResult>((resolve) => (release = resolve)) : writesOk(ctx, io, call));
    const { store, orch } = setup(handler, repo(), { cancel: async () => release({ ...ok, status: "failed", error: { kind: "cancelled", message: "stopped" } }) });
    const run = await orch.startRun(request, user);
    const driving = orch.drive(run.id);
    await vi_waitFor(() => store.tasksOfRun(run.id)[0]?.status === "running");
    await expect(orch.pause(run.id, { kind: "agent", profile: "implementer", adapter: "fake" })).rejects.toThrow(/owner/);
    await orch.pause(run.id, user, "let me look");
    await driving;
    expect(store.getRun(run.id)?.status).toBe("paused");
    expect(store.tasksOfRun(run.id).map((t) => t.status)).toEqual(["paused"]);
    expect(types(store, run.id)).not.toContain("task.completed");
    expect(store.events({ runId: run.id }).filter((e) => e.type === "workspace.handoff").map((e) => (e.payload as { to: string }).to)).toEqual(["human"]);
    expect(store.getWorkspace(store.getRun(run.id)!.workspace_id)?.holder).toBe("human");
    await expect(orch.pause(run.id, user)).rejects.toThrow(/already paused/);
    expect(() => orch.resume(run.id, { kind: "agent", profile: "implementer", adapter: "fake" })).toThrow(/owner/);

    orch.resume(run.id, user);
    expect(store.getWorkspace(store.getRun(run.id)!.workspace_id)?.holder).toBe("agent");
    await orch.drive(run.id);
    expect(store.getRun(run.id)?.status).toBe("done");
    expect(calls).toBe(2);
    expect(() => orch.resume(run.id, user)).toThrow(/not paused/);
  });
});

describe("a Flow with a human step", () => {
  const gate = parseFlow(`apiVersion: manta/v1
kind: Flow
metadata: { name: gate, description: "an agent, then the owner, then the checks" }
nodes:
  - id: implement
    type: agent
    profile: implementer
  - id: look
    type: human
    instructions: |
      Read the change and fix what you do not like.
      Then hand it back.
  - id: verify
    type: action
    uses: verification.run
edges:
  - implement -> look -> verify
`, "gate");

  it("hands the workspace to the owner at the human node, and carries on to the next node when it is handed back", async () => {
    let calls = 0;
    const { store, orch } = setup((ctx, io, call) => (++calls, writesOk(ctx, io, call)), repo(), { extraFlows: [["gate", gate]] });
    const run = await orch.startRun({ ...request, flow: "gate" } as typeof request, user);
    await orch.drive(run.id);
    // stopped at the human node: paused, the workspace is the owner's, nothing else started
    expect(store.getRun(run.id)?.status).toBe("paused");
    const why = store.events({ runId: run.id }).filter((e) => e.type === "run.status_changed").map((e) => (e.payload as { reason?: string }).reason ?? "");
    expect(why.at(-1)).toContain("Read the change"); // the run says what it waits for
    expect(store.tasksOfRun(run.id).map((t) => `${t.node_id}:${t.status}`)).toEqual(["implement:succeeded", "look:paused"]);
    expect(store.getWorkspace(run.workspace_id)?.holder).toBe("human");
    const handoff = store.events({ runId: run.id }).filter((e) => e.type === "workspace.handoff").map((e) => e.payload as { to: string; note?: string });
    expect(handoff).toHaveLength(1);
    expect(handoff[0]).toMatchObject({ to: "human" });
    expect(handoff[0]!.note).toContain("Read the change");
    expect(calls).toBe(1); // the agent did not run again

    expect(() => orch.resume(run.id, { kind: "agent", profile: "implementer", adapter: "fake" })).toThrow(/owner/);
    orch.resume(run.id, user, "looked, one fix");
    expect(store.getWorkspace(run.workspace_id)?.holder).toBe("agent");
    await orch.drive(run.id);
    expect(store.getRun(run.id)?.status).toBe("done");
    expect(store.tasksOfRun(run.id).map((t) => `${t.node_id}:${t.status}`)).toEqual(["implement:succeeded", "look:succeeded", "verify:succeeded"]);
    expect(store.tasksOfRun(run.id).find((t) => t.node_id === "look")?.outputs).toEqual({ note: "looked, one fix" });
    expect(calls).toBe(1); // handing back does not re-run the agent
  });

  it("stays paused across a daemon restart, and cancelling it ends the run", async () => {
    const { store, orch, make } = setup(writesOk, repo(), { extraFlows: [["gate", gate]] });
    const run = await orch.startRun({ ...request, flow: "gate" } as typeof request, user);
    await orch.drive(run.id);
    const again = make();
    expect(again.recover()).toEqual([]); // a paused run is not driven by itself
    expect(store.getRun(run.id)?.status).toBe("paused");
    await again.cancel(run.id, user);
    expect(store.getRun(run.id)?.status).toBe("cancelled");
  });
});

describe("restarts", () => {
  /** A hanging adapter that, once the daemon stops, gives up as an aborted agent does. */
  const hanging = () => {
    let release!: (r: TaskResult) => void;
    const handler: Handler = (_ctx, io) => {
      io.emit({ kind: "resume_token", token: "sess-1" });
      return new Promise<TaskResult>((resolve) => (release = resolve));
    };
    return { handler, cancel: async () => release({ ...ok, status: "failed", error: { kind: "cancelled", message: "stopped" } }) };
  };

  it("leaves a run it was stopped in as it was, and a new orchestrator finishes it, resuming the agent's session", async () => {
    const h = hanging();
    const first = setup(h.handler, repo(), { cancel: h.cancel });
    const run = await first.orch.startRun(request, user);
    const driving = first.orch.drive(run.id);
    await vi_waitFor(() => first.store.tasksOfRun(run.id)[0]?.status === "running");
    await first.orch.stop();
    await driving;
    expect(first.store.getRun(run.id)?.status).toBe("executing");
    expect(first.store.tasksOfRun(run.id).map((t) => [t.status, t.attempt])).toEqual([["interrupted", 1]]);
    expect(first.store.events({ runId: run.id }).filter((e) => e.type === "task.completed")).toHaveLength(0);

    // A new process: same event log, an adapter that works.
    const contexts: TaskContext[] = [];
    const second = new Orchestrator({
      store: first.store,
      runtime: new AgentRuntime({ adapters: new Map([["fake", fakeAdapter((ctx, io, call) => (contexts.push(ctx), writesOk(ctx, io, call))).adapter]]), publish: (e) => void first.store.append([e]) }),
      policy: new PolicyEngine(),
      flows: new Map([["task", flow]]),
      adapters: ["fake"],
      defaultAdapter: "fake",
      home: mkdtempSync(join(tmpdir(), "manta-orch-home-")),
    });
    expect(second.recover()).toEqual([run.id]);
    expect(first.store.tasksOfRun(run.id)[0]?.status).toBe("ready");
    await second.drive(run.id);
    expect(first.store.getRun(run.id)?.status).toBe("done");
    expect(contexts[0]).toMatchObject({ attempt: 2, resumeToken: "sess-1" });
  });

  it("recovers a task a crash left running, and leaves finished and waiting runs alone", async () => {
    const { store, orch } = setup(writesOk);
    const done = await orch.startRun(request, user);
    await orch.drive(done.id);
    expect(store.getRun(done.id)?.status).toBe("done");

    const crashed = await orch.startRun(request, user);
    store.append([
      { type: "task.created", run_id: crashed.id, task_id: "task_crash", actor: user, payload: { node_id: "implement", type: "agent", profile: "implementer", adapter: "fake", max_attempts: 2, iteration: 1, stage: "executing" } },
      { type: "task.status_changed", run_id: crashed.id, task_id: "task_crash", actor: user, payload: { from: "pending", to: "ready", attempt: 0 } },
      { type: "task.status_changed", run_id: crashed.id, task_id: "task_crash", actor: user, payload: { from: "ready", to: "running", attempt: 1 } },
    ]);
    expect(orch.recover()).toEqual([crashed.id]);
    expect(store.getTask("task_crash")?.status).toBe("ready");
    await orch.drive(crashed.id);
    expect(store.getRun(crashed.id)?.status).toBe("done");
  });

  it("fails a task that has been interrupted too many times, and with it the run", async () => {
    const { store, orch } = setup(writesOk);
    const run = await orch.startRun(request, user);
    store.append([
      { type: "task.created", run_id: run.id, task_id: "task_loop", actor: user, payload: { node_id: "implement", type: "agent", profile: "implementer", adapter: "fake", max_attempts: 2, iteration: 1, stage: "executing" } },
      { type: "task.status_changed", run_id: run.id, task_id: "task_loop", actor: user, payload: { from: "pending", to: "ready", attempt: 0 } },
      { type: "task.status_changed", run_id: run.id, task_id: "task_loop", actor: user, payload: { from: "ready", to: "running", attempt: 5 } },
    ]);
    expect(orch.recover()).toEqual([run.id]);
    expect(store.getTask("task_loop")).toMatchObject({ status: "failed", error: expect.stringContaining("interrupted too many times") });
    await orch.drive(run.id);
    expect(store.getRun(run.id)?.status).toBe("failed");
  });
});

describe("policy", () => {
  it("asks before the agent edits at autonomy 1, and resumes after approval, even in a new orchestrator", async () => {
    const { store, orch, make } = setup(writesOk, repo("autonomy_level: 1\nverify:\n  - name: ok-file\n    run: " + node + " check.js\n"));
    const run = await orch.startRun(request, user);
    await orch.drive(run.id);
    expect(store.getRun(run.id)?.status).toBe("awaiting_approval");
    const [approval] = store.listApprovals("pending");
    expect(approval).toMatchObject({ action: "task.start", resource: "implementer" });
    expect(store.tasksOfRun(run.id)[0]?.status).toBe("waiting_approval");

    const second = make();
    expect(() => second.decide(approval!.id, "approved", { kind: "agent", profile: "implementer", adapter: "fake" })).toThrow(/only a user/);
    second.decide(approval!.id, "approved", user);
    await second.drive(run.id);
    // verification.run needs its own approval below level 2.
    expect(store.getRun(run.id)?.status).toBe("awaiting_approval");
    const verifyApproval = store.listApprovals("pending")[0]!;
    expect(verifyApproval.action).toBe("verification.run");
    second.decide(verifyApproval.id, "approved", user);
    await second.drive(run.id);
    expect(store.getRun(run.id)?.status).toBe("done");
  });

  it("ends the run when an approval is rejected, and refuses to decide twice", async () => {
    const { store, orch, contexts } = setup(writesOk, repo("autonomy_level: 0\n"));
    const run = await orch.startRun(request, user);
    await orch.drive(run.id);
    const [approval] = store.listApprovals("pending");
    orch.decide(approval!.id, "rejected", user, "no");
    expect(() => orch.decide(approval!.id, "approved", user)).toThrow(/already rejected/);
    await orch.drive(run.id);
    expect(store.getRun(run.id)?.status).toBe("failed");
    expect(contexts).toHaveLength(0);
  });

  it("runs setup commands the project's allowlist names, and stops at the first one it does not", async () => {
    const config = `allowlist:\n  - ${node} setup.js\nsetup:\n  - ${node} setup.js\n  - touch not-allowed.txt\nverify:\n  - name: ok-file\n    run: ${node} check.js\n`;
    const { store, orch, contexts } = setup(writesOk, repo(config));
    const run = await orch.startRun(request, user);
    await orch.drive(run.id);
    const ws = store.getWorkspace(run.workspace_id)!;
    expect(existsSync(join(ws.path, "setup-ran.txt"))).toBe(true);
    expect(existsSync(join(ws.path, "not-allowed.txt"))).toBe(false);
    expect(contexts).toHaveLength(0);
    expect(store.getRun(run.id)?.status).toBe("failed");
    expect(store.events({ runId: run.id }).at(-1)).toMatchObject({ payload: { reason: expect.stringContaining("setup failed: touch not-allowed.txt (denied)") } });
  });

  it("fails the run, without starting an agent, when setup fails", async () => {
    const config = `allowlist:\n  - ${node} nope.js\nsetup:\n  - ${node} nope.js\n`;
    const { store, orch, contexts } = setup(writesOk, repo(config));
    const run = await orch.startRun(request, user);
    await orch.drive(run.id);
    expect(contexts).toHaveLength(0);
    expect(store.getRun(run.id)?.status).toBe("failed");
    expect(store.events({ runId: run.id }).at(-1)).toMatchObject({ payload: { reason: expect.stringContaining("setup failed") } });
  });
});

describe("startRun", () => {
  it("refuses an unknown project, flow or adapter, an empty prompt, an invalid project config", async () => {
    const { orch } = setup(writesOk, repo("autonomy_level: 9\n"));
    const code = async (req: Parameters<Orchestrator["startRun"]>[0]) => orch.startRun(req, user).catch((e: OrchestratorError) => e.code);
    expect(await code({ ...request, project_id: "prj_x" })).toBe("unknown_project");
    expect(await code({ ...request, flow: "nope" })).toBe("unknown_flow");
    expect(await code({ ...request, adapter: "nope" })).toBe("unknown_adapter");
    expect(await code({ ...request, prompt: "  " })).toBe("invalid_request");
    expect(await code(request)).toBe("invalid_config");
  });

  it("refuses a folder that is not a repository", async () => {
    const { orch } = setup(writesOk, mkdtempSync(join(tmpdir(), "manta-orch-plain-")));
    await expect(orch.startRun(request, user)).rejects.toMatchObject({ code: "invalid_repo" });
  });
});

async function vi_waitFor(condition: () => boolean, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("a Flow the owner published (Flow Studio, ADR 0015)", () => {
  const yaml = readFileSync(new URL("../../../flows/task.yaml", import.meta.url), "utf8").replace(/name: task\b/, "name: mine");
  const publish = (store: EventStore, version: number, text: string) => store.append([{ type: "flow.published", run_id: null, task_id: null, actor: user, payload: { name: "mine", version, yaml: text } }]);

  it("runs the version that was latest when the run started, and a later version does not change it", async () => {
    const { store, orch } = setup(writesOk);
    await expect(orch.startRun({ ...request, flow: "mine" }, user)).rejects.toMatchObject({ code: "unknown_flow" });
    publish(store, 1, yaml);
    const run = await orch.startRun({ ...request, flow: "mine" }, user);
    expect(run.flow_version).toBe(1);
    publish(store, 2, yaml.replace("default: 3", "default: 1")); // a new version while the run has not driven yet
    await orch.drive(run.id);
    expect(store.getRun(run.id)?.status).toBe("done");
    expect(store.getRun(run.id)?.flow_version).toBe(1);
    expect((await orch.startRun({ ...request, flow: "mine" }, user)).flow_version).toBe(2);
  });

  it("lets a built-in Flow shadow a published one of the same name", async () => {
    const { store, orch } = setup(writesOk);
    store.append([{ type: "flow.published", run_id: null, task_id: null, actor: user, payload: { name: "task", version: 1, yaml } }]);
    const run = await orch.startRun(request, user);
    expect(run.flow_version).toBeNull();
  });

  it("rejects a save out of order and a version out of order", () => {
    const { store } = setup(writesOk);
    const save = (revision: number) => store.append([{ type: "flow.draft_saved", run_id: null, task_id: null, actor: user, payload: { name: "mine", yaml: "x", revision } }]);
    expect(() => save(2)).toThrow();
    save(1);
    expect(() => save(1)).toThrow();
    save(2);
    expect(() => publish(store, 2, yaml)).toThrow();
    publish(store, 1, yaml);
    expect(store.getFlowDraft("mine")).toBeUndefined(); // publishing consumes the draft
  });
});

describe("a prompt with a secret in it (ADR 0017)", () => {
  const secret = "sk-ant-api03-abcdefghijklmnopqrstuv";

  it("masks it everywhere it is logged, gives the agent the text as written, and forgets the original when the run ends", async () => {
    const { store, orch, contexts } = setup(writesOk);
    const run = await orch.startRun({ ...request, prompt: `call the api with ${secret}` }, user);
    expect(store.getRun(run.id)?.prompt).toBe("call the api with [REDACTED]");
    expect(store.rawPrompt(run.id)).toBe(`call the api with ${secret}`);
    await orch.drive(run.id);
    expect(store.getRun(run.id)?.status).toBe("done");
    expect(contexts[0]?.instructions).toContain(`call the api with ${secret}`);
    expect(JSON.stringify(store.events({}))).not.toContain("abcdefghijklmnopqrstuv");
    expect(store.rawPrompt(run.id)).toBeUndefined();
    expect(store.verifyChain().ok).toBe(true);
  });

  it("keeps nothing extra for an ordinary prompt, and drops the original when a run is cancelled", async () => {
    const { store, orch } = setup(writesOk);
    const plain = await orch.startRun(request, user);
    expect(store.rawPrompt(plain.id)).toBeUndefined();
    const secretRun = await orch.startRun({ ...request, prompt: `x ${secret}` }, user);
    expect(store.rawPrompt(secretRun.id)).toBeDefined();
    await orch.cancel(secretRun.id, user);
    expect(store.rawPrompt(secretRun.id)).toBeUndefined();
  });
});

describe("the pr Flow: commit, push and a draft pull request", () => {
  const prFlow = parseFlow(readFileSync(new URL("../../../flows/pr.yaml", import.meta.url), "utf8"), "flows/pr.yaml");
  /** A repository with a bare `origin`, and a stand-in `gh` on the PATH that records its arguments. */
  function withOrigin() {
    const repoPath = repo();
    const origin = mkdtempSync(join(tmpdir(), "manta-orch-origin-"));
    execFileSync("git", ["init", "-q", "--bare", origin]);
    git(repoPath, "remote", "add", "origin", origin);
    const bin = mkdtempSync(join(tmpdir(), "manta-orch-gh-"));
    const log = join(bin, "gh.log");
    writeFileSync(join(bin, "gh"), `#!/bin/sh\necho "$@" >> "${log}"\necho https://github.com/o/r/pull/3\n`);
    chmodSync(join(bin, "gh"), 0o755);
    const oldPath = process.env.PATH;
    process.env.PATH = `${bin}:${oldPath}`;
    return { repoPath, origin, log, restore: () => void (process.env.PATH = oldPath) };
  }

  it("at autonomy 3 commits the work, pushes the run's branch and opens a draft, recording both", async () => {
    const o = withOrigin();
    try {
      const { store, orch } = setup(writesOk, o.repoPath, { autonomy: 3, extraFlows: [["pr", prFlow]] });
      const run = await orch.startRun({ ...request, flow: "pr", prompt: "Create ok.txt." }, user);
      await orch.drive(run.id);
      expect(store.getRun(run.id)?.status).toBe("done");
      const types2 = types(store, run.id);
      expect(types2).toContain("workspace.committed");
      expect(types2).toContain("github.pr_opened");
      expect(git(o.origin, "branch", "--list")).toContain("manta/");
      const args = readFileSync(o.log, "utf8");
      expect(args).toContain("pr create --draft --head manta/");
      expect(args).toContain("--title feat: create ok.txt");
      expect(args).not.toContain("Create ok.txt"); // the prompt is not copied into the body
    } finally {
      o.restore();
    }
  });

  it("below autonomy 3 asks for an approval first and does nothing until it is given", async () => {
    const o = withOrigin();
    try {
      const { store, orch } = setup(writesOk, o.repoPath, { autonomy: 2, extraFlows: [["pr", prFlow]] });
      const run = await orch.startRun({ ...request, flow: "pr" }, user);
      await orch.drive(run.id);
      expect(store.getRun(run.id)?.status).toBe("awaiting_approval");
      expect(existsSync(o.log)).toBe(false); // gh has not been called
      expect(git(o.origin, "branch", "--list")).toBe("");
      const approval = store.listApprovals("pending")[0]!;
      expect(approval.action).toBe("github.pr.create");
      orch.decide(approval.id, "approved", user);
      await orch.drive(run.id);
      expect(store.getRun(run.id)?.status).toBe("done");
      expect(git(o.origin, "branch", "--list")).toContain("manta/");
      expect(readFileSync(o.log, "utf8")).toContain("pr create --draft");
    } finally {
      o.restore();
    }
  });
});
