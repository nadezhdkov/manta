import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Actor, NewEvent } from "@manta/contracts";
import { EventStore, ProjectionError } from "../src/index.ts";

const user: Actor = { kind: "user", via: "cli" };
const system: Actor = { kind: "system", component: "test" };

const ev = <T extends NewEvent>(e: Omit<T, "actor"> & { actor?: Actor }): NewEvent => ({ actor: user, ...e }) as NewEvent;

const project = (id = "prj_1") => ev({ type: "project.added", run_id: null, task_id: null, payload: { project_id: id, name: "demo", repo: null, path: "/work/demo" } });
const workspace = (id = "ws_1", projectId = "prj_1") =>
  ev({ type: "workspace.created", run_id: null, task_id: null, payload: { workspace_id: id, project_id: projectId, name: "main", kind: "worktree", path: `/wt/${id}`, branch: `manta/${id}`, base_commit: "abc123" } });
const run = (id = "run_1", workspaceId = "ws_1") =>
  ev({
    type: "run.created",
    run_id: id,
    task_id: null,
    payload: { workspace_id: workspaceId, prompt: "fix it", budget: 2, adapter: "claude-code", profile: "implementer", allow_commands: ["npm test"] },
  });
const runStatus = (id: string, from: "created" | "executing" | "done", to: "executing" | "done") =>
  ev({ type: "run.status_changed", run_id: id, task_id: null, payload: { from, to } });

let store: EventStore;
beforeEach(() => {
  let n = 0;
  // A clock that moves one second per event keeps timestamps distinct and ordered.
  store = new EventStore(":memory:", { now: () => new Date(Date.UTC(2026, 11, 8, 12, 0, n++)) });
});
afterEach(() => store.close());

describe("append and projections", () => {
  it("projects a project, a workspace, a run, a task, usage and an approval", () => {
    store.append([project(), workspace(), run()]);
    store.append([
      ev({ type: "task.created", run_id: "run_1", task_id: "task_1", payload: { node_id: "implement", type: "agent", profile: "implementer", adapter: "claude-code", max_attempts: 2 } }),
      ev({ type: "task.status_changed", run_id: "run_1", task_id: "task_1", payload: { from: "pending", to: "ready", attempt: 0 } }),
      ev({ type: "model.call.completed", run_id: "run_1", task_id: "task_1", payload: { model: "m", tokens_in: 10, tokens_out: 5, cached_tokens: 0, cost: 0.25 } }),
      ev({ type: "model.call.completed", run_id: "run_1", task_id: "task_1", payload: { model: "m", tokens_in: 1, tokens_out: 1, cached_tokens: 0, cost: 0.5, billing: "plan" } }),
      ev({ type: "approval.requested", run_id: "run_1", task_id: "task_1", payload: { approval_id: "apr_1", action: "github.pr.create", resource: "r", reason: "why", summary: "what" } }),
    ]);

    expect(store.listProjects().map((p) => p.id)).toEqual(["prj_1"]);
    expect(store.listWorkspaces("prj_1")[0]).toMatchObject({ id: "ws_1", kind: "worktree", branch: "manta/ws_1", holder: "agent" });
    const r = store.getRun("run_1")!;
    expect(r).toMatchObject({ status: "created", allow_commands: ["npm test"], cost_total: 0.25, plan_cost: 0.5 });
    expect(store.getRun(r.name)?.id).toBe("run_1");
    expect(store.getTask("task_1")).toMatchObject({ status: "ready", cost: 0.25, plan_cost: 0.5 });
    expect(store.usageTotals()).toEqual({ billed: 0.25, plan: 0.5, calls: 2 });
    expect(store.listApprovals("pending")).toHaveLength(1);
  });

  it("keeps the latest plan-limit reading per agent and window", () => {
    const q = (adapter: string, window: string, utilization: number, extra: Record<string, unknown> = {}) =>
      ev({ type: "agent.quota", run_id: null, task_id: null, actor: system, payload: { adapter, window, utilization, ...extra } });
    store.append([q("claude-code", "5h", 40, { resets_at: "2026-12-14T20:00:00Z" }), q("codex", "5h", 10), q("claude-code", "5h", 55, { exhausted: true })]);
    expect(store.listQuota().map((r) => [r.adapter, r.window, r.utilization, r.resets_at, r.exhausted])).toEqual([
      ["claude-code", "5h", 55, null, true],
      ["codex", "5h", 10, null, false],
    ]);
  });

  it("sums model use per day (zeros filled in) and per model, billed apart from plan", () => {
    let day = "2026-11-01T09:00:00.000Z";
    const s2 = new EventStore(":memory:", { now: () => new Date(day) });
    s2.append([project(), workspace(), run(), ev({ type: "task.created", run_id: "run_1", task_id: "task_1", payload: { node_id: "implement", type: "agent", profile: "implementer", adapter: "claude-code", max_attempts: 2 } })]);
    const call = (when: string, payload: Record<string, unknown>) => { day = when; s2.append([ev({ type: "model.call.completed", run_id: "run_1", task_id: "task_1", payload: payload as never })]); };
    call("2026-11-01T09:00:00.000Z", { model: "big", tokens_in: 1, tokens_out: 1, cached_tokens: 0, cost: 9 });
    call("2026-12-08T10:00:00.000Z", { model: "big", tokens_in: 100, tokens_out: 50, cached_tokens: 20, cost: 0.4 });
    call("2026-12-09T09:00:00.000Z", { model: "small", tokens_in: 10, tokens_out: 5, cached_tokens: 0, cost: 0.1, billing: "plan" });
    const o = s2.usageOverview(3, new Date("2026-12-09T12:00:00Z"));
    expect(o.daily.map((d) => d.day)).toEqual(["2026-12-07", "2026-12-08", "2026-12-09"]);
    expect(o.daily[0]).toMatchObject({ calls: 0, tokens_in: 0, billed: 0 });
    expect(o.daily[1]).toMatchObject({ calls: 1, tokens_in: 100, tokens_out: 50, cached_tokens: 20, billed: 0.4, plan: 0 });
    expect(o.daily[2]).toMatchObject({ calls: 1, billed: 0, plan: 0.1 });
    expect(o.totals).toMatchObject({ calls: 2, billed: 0.4, plan: 0.1 }); // the November call is outside the window
    expect(o.models.map((m) => [m.model, m.tokens])).toEqual([["big", 150], ["small", 15]]);
  });

  it("keeps a task's inputs, outputs and resume token, and rebuilds them from the log", () => {
    store.append([project(), workspace(), run()]);
    store.append([
      ev({ type: "task.created", run_id: "run_1", task_id: "task_1", payload: { node_id: "implement", type: "agent", profile: "implementer", adapter: "claude-code", max_attempts: 2, inputs: { previous_failures: "lint" } } }),
      ev({ type: "task.resume_token", run_id: "run_1", task_id: "task_1", payload: { adapter: "claude-code", token: "sess-1" } }),
      ev({ type: "task.resume_token", run_id: "run_1", task_id: "task_1", payload: { adapter: "claude-code", token: "sess-2" } }),
      ev({ type: "task.completed", run_id: "run_1", task_id: "task_1", payload: { status: "succeeded", summary: "done", cost: 0, duration_ms: 5, outputs: { summary: "done" } } }),
    ]);
    const expected = { inputs: { previous_failures: "lint" }, outputs: { summary: "done" }, resume_token: "sess-2" };
    expect(store.getTask("task_1")).toMatchObject(expected);
    store.rebuildProjections();
    expect(store.getTask("task_1")).toMatchObject(expected);
  });

  it("assigns increasing seq and publishes to listeners only after the commit", () => {
    const seen: number[] = [];
    store.subscribe((e) => {
      // By the time a listener runs, the event is already readable from the log.
      expect(store.events({ afterSeq: e.seq - 1, limit: 1 })[0]?.id).toBe(e.id);
      seen.push(e.seq);
    });
    store.append([project(), workspace()]);
    expect(seen).toEqual([1, 2]);
  });

  it("does not let a failing listener break the writer", () => {
    store.subscribe(() => {
      throw new Error("boom");
    });
    expect(() => store.append([project()])).not.toThrow();
    expect(store.listProjects()).toHaveLength(1);
  });

  it("writes nothing when one event of the batch is invalid", () => {
    store.append([project()]);
    expect(() => store.append([workspace(), ev({ type: "project.removed", run_id: null, task_id: null, payload: { project_id: "prj_missing" } })])).toThrow(ProjectionError);
    expect(store.listWorkspaces()).toEqual([]);
    expect(store.events()).toHaveLength(1);
    expect(store.verifyChain()).toMatchObject({ ok: true, events: 1 });
  });

  it("rejects a payload that does not match its schema, before writing", () => {
    expect(() => store.append([{ type: "project.removed", run_id: null, task_id: null, actor: user, payload: {} as never }])).toThrow();
    expect(store.events()).toEqual([]);
  });
});

describe("invariants", () => {
  it("refuses a workspace for an unknown or removed project", () => {
    expect(() => store.append([workspace("ws_1", "prj_nope")])).toThrow(/unknown or removed project/);
    store.append([project()]);
    store.append([ev({ type: "project.removed", run_id: null, task_id: null, payload: { project_id: "prj_1" } })]);
    expect(() => store.append([workspace()])).toThrow(/unknown or removed project/);
  });

  it("refuses to remove a project that still has a workspace", () => {
    store.append([project(), workspace()]);
    expect(() => store.append([ev({ type: "project.removed", run_id: null, task_id: null, payload: { project_id: "prj_1" } })])).toThrow(/still has 1 workspace/);
  });

  it("refuses a run in a missing workspace and a task in a missing run", () => {
    store.append([project()]);
    expect(() => store.append([run("run_1", "ws_nope")])).toThrow(/unknown or deleted workspace/);
    expect(() =>
      store.append([ev({ type: "task.created", run_id: "run_nope", task_id: "task_1", payload: { node_id: "n", type: "agent", profile: "p", adapter: "a", max_attempts: 1 } })]),
    ).toThrow(/unknown run/);
  });

  it("refuses a workspace deletion while a run is unfinished, then allows it once the run is done", () => {
    store.append([project(), workspace(), run()]);
    const del = ev({ type: "workspace.deleted", run_id: null, task_id: null, payload: { workspace_id: "ws_1" } });
    expect(() => store.append([del])).toThrow(/unfinished run/);
    store.append([runStatus("run_1", "created", "executing"), runStatus("run_1", "executing", "done")]);
    store.append([del]);
    expect(store.listWorkspaces()).toEqual([]);
    expect(store.listWorkspaces(undefined, true)[0]?.deleted_at).not.toBeNull();
  });

  it("rejects a run transition the machine forbids, or one whose `from` is stale", () => {
    store.append([project(), workspace(), run()]);
    expect(() => store.append([runStatus("run_1", "executing", "done")])).toThrow(/invalid run transition/);
    store.append([runStatus("run_1", "created", "executing")]);
    expect(store.getRun("run_1")?.status).toBe("executing");
    expect(() => store.append([runStatus("run_1", "created", "executing")])).toThrow(/invalid run transition/);
  });

  it("decides an approval once, and only with one of its choices", () => {
    store.append([
      project(),
      workspace(),
      run(),
      ev({ type: "task.created", run_id: "run_1", task_id: "task_1", payload: { node_id: "n", type: "approval", profile: "p", adapter: "a", max_attempts: 1 } }),
      ev({ type: "approval.requested", run_id: "run_1", task_id: "task_1", payload: { approval_id: "apr_1", action: "flow.approval", resource: "r", reason: "x", summary: "y", choices: ["c1", "c2"] } }),
    ]);
    const decide = (choice?: string) =>
      ev({ type: "approval.decided", run_id: "run_1", task_id: "task_1", payload: { approval_id: "apr_1", decision: "approved", ...(choice ? { choice } : {}) } });
    expect(() => store.append([decide("c3")])).toThrow(/not one of/);
    store.append([decide("c2")]);
    expect(store.getApproval("apr_1")).toMatchObject({ status: "approved", choice: "c2" });
    expect(store.taskApproved("task_1", "flow.approval")).toBe(true);
    expect(() => store.append([decide("c1")])).toThrow(/already approved/);
  });

  it("moves a workspace between the agent and the human on a hand-off", () => {
    store.append([project(), workspace()]);
    store.append([ev({ type: "workspace.handoff", run_id: null, task_id: null, payload: { workspace_id: "ws_1", to: "human", note: "fixing the typo" } })]);
    expect(store.getWorkspace("ws_1")?.holder).toBe("human");
    store.append([ev({ type: "workspace.handoff", run_id: null, task_id: null, actor: system, payload: { workspace_id: "ws_1", to: "agent" } })]);
    expect(store.getWorkspace("ws_1")?.holder).toBe("agent");
  });
});

describe("devices", () => {
  const hash = (c: string) => c.repeat(64);
  const paired = (id: string, c: string) => ev({ type: "device.paired", run_id: null, task_id: null, payload: { device_id: id, name: `phone ${id}`, token_hash: hash(c) } });

  it("keeps a phone's edit grant apart from the terminal grant; an event without `edit` leaves it alone", () => {
    const grant = (payload: Record<string, unknown>) => ev({ type: "device.grants_changed", run_id: null, task_id: null, payload: payload as never });
    store.append([paired("dev_2", "b")]);
    expect(store.getDevice("dev_2")).toMatchObject({ terminal: false, edit: false });
    store.append([grant({ device_id: "dev_2", terminal: false, edit: true })]);
    expect(store.getDevice("dev_2")).toMatchObject({ terminal: false, edit: true });
    store.append([grant({ device_id: "dev_2", terminal: true })]); // from before file edits existed
    expect(store.getDevice("dev_2")).toMatchObject({ terminal: true, edit: true });
    store.append([grant({ device_id: "dev_2", terminal: true, edit: false })]);
    expect(store.deviceByTokenHash(hash("b"))).toMatchObject({ terminal: true, edit: false });
  });

  it("keeps a phone's terminal grant: off by default, changed by the owner, refused for a revoked phone", () => {
    const grant = (id: string, terminal: boolean) => ev({ type: "device.grants_changed", run_id: null, task_id: null, payload: { device_id: id, terminal } });
    store.append([paired("dev_1", "a")]);
    expect(store.getDevice("dev_1")?.terminal).toBe(false);
    store.append([grant("dev_1", true)]);
    expect(store.getDevice("dev_1")?.terminal).toBe(true);
    expect(store.deviceByTokenHash(hash("a"))?.terminal).toBe(true);
    store.append([grant("dev_1", false)]);
    expect(store.getDevice("dev_1")?.terminal).toBe(false);
    store.append([ev({ type: "device.revoked", run_id: null, task_id: null, payload: { device_id: "dev_1" } })]);
    expect(() => store.append([grant("dev_1", true)])).toThrow();
    expect(() => store.append([grant("dev_nope", true)])).toThrow();
  });

  it("finds a live device by its token's hash, and stops finding it once revoked", () => {
    store.append([paired("dev_1", "a"), paired("dev_2", "b")]);
    expect(store.deviceByTokenHash(hash("a"))).toMatchObject({ id: "dev_1", name: "phone dev_1", revoked_at: null });
    expect(store.deviceByTokenHash(hash("c"))).toBeUndefined();
    store.append([ev({ type: "device.revoked", run_id: null, task_id: null, payload: { device_id: "dev_1" } })]);
    expect(store.deviceByTokenHash(hash("a"))).toBeUndefined();
    expect(store.listDevices().map((d) => d.id)).toEqual(["dev_2"]);
    expect(store.listDevices(true).map((d) => d.id)).toEqual(["dev_1", "dev_2"]);
    expect(store.getDevice("dev_1")?.revoked_at).not.toBeNull();
  });

  it("refuses to revoke an unknown device, and two devices with one token", () => {
    expect(() => store.append([ev({ type: "device.revoked", run_id: null, task_id: null, payload: { device_id: "dev_x" } })])).toThrow(/unknown device/);
    store.append([paired("dev_1", "a")]);
    expect(() => store.append([paired("dev_2", "a")])).toThrow();
  });

  it("never holds the token, and rebuilds from the log", () => {
    store.append([paired("dev_1", "a")]);
    store.rebuildProjections();
    expect(store.listDevices()).toHaveLength(1);
    expect(JSON.stringify(store.listDevices())).not.toContain(hash("a"));
  });
});

describe("hash chain", () => {
  it("verifies a clean log and reports its head", () => {
    store.append([project(), workspace()]);
    const report = store.verifyChain();
    expect(report).toMatchObject({ ok: true, events: 2, broken: null });
    expect(store.hasHash(report.head!)).toBe(true);
  });

  it("refuses to update or delete an event", () => {
    store.append([project()]);
    expect(() => store.db.exec("UPDATE events SET type = 'project.removed'")).toThrow(/append-only/);
    expect(() => store.db.exec("DELETE FROM events")).toThrow(/append-only/);
  });

  it("finds an event changed behind the store's back, and says where", () => {
    store.append([project(), workspace(), run()]);
    store.db.exec("DROP TRIGGER events_no_update");
    store.db.exec(`UPDATE events SET payload = replace(payload, 'fix it', 'rm -rf') WHERE type = 'run.created'`);
    const report = store.verifyChain();
    expect(report.ok).toBe(false);
    expect(report.broken).toMatchObject({ seq: 3 });
    expect(report.events).toBe(3);
  });

  it("finds a removed event", () => {
    store.append([project(), workspace(), run()]);
    store.db.exec("DROP TRIGGER events_no_delete");
    store.db.exec("DELETE FROM events WHERE seq = 2");
    expect(store.verifyChain()).toMatchObject({ ok: false, broken: { seq: 3 } });
  });
});

describe("replay and persistence", () => {
  const dump = (s: EventStore) => ({
    projects: s.listProjects(true),
    workspaces: s.listWorkspaces(undefined, true),
    runs: s.listRuns(),
    tasks: s.tasksOfRun("run_1"),
    approvals: s.listApprovals(),
    usage: s.usageTotals(),
  });

  it("rebuilds projections from the log to exactly what they were", () => {
    store.append([project(), workspace(), run()]);
    store.append([
      ev({ type: "task.created", run_id: "run_1", task_id: "task_1", payload: { node_id: "n", type: "agent", profile: "p", adapter: "a", max_attempts: 1 } }),
      ev({ type: "model.call.completed", run_id: "run_1", task_id: "task_1", payload: { model: "m", tokens_in: 1, tokens_out: 1, cached_tokens: 0, cost: 1 } }),
      runStatus("run_1", "created", "executing"),
    ]);
    const before = dump(store);
    store.db.exec("DELETE FROM runs; DELETE FROM tasks; DELETE FROM usage");
    store.rebuildProjections();
    expect(dump(store)).toEqual(before);
  });

  describe("on disk", () => {
    let dir: string;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "manta-store-"));
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it("keeps the log and the chain across a restart, and chains new events to the old head", () => {
      const path = join(dir, "manta.db");
      const first = new EventStore(path);
      first.append([project(), workspace()]);
      const head = first.verifyChain().head;
      first.close();

      const second = new EventStore(path);
      expect(second.listWorkspaces()).toHaveLength(1);
      second.append([run()]);
      expect(second.verifyChain()).toMatchObject({ ok: true, events: 3 });
      expect(second.hasHash(head!)).toBe(true);
      second.close();
    });

    it("derives the projections again when their version changed", () => {
      const path = join(dir, "manta.db");
      const first = new EventStore(path);
      first.append([project(), workspace()]);
      first.db.exec("DROP TABLE workspaces; PRAGMA user_version = 0");
      first.close();

      const second = new EventStore(path);
      expect(second.listWorkspaces()).toHaveLength(1);
      second.close();
    });
  });
});

describe("secrets never reach the log (ADR 0017)", () => {
  const secret = "sk-ant-api03-abcdefghijklmnopqrstuv";

  it("masks any string of any payload before it is stored, hashed or heard, and the chain still verifies", () => {
    store.append([project(), workspace()]);
    const heard: string[] = [];
    store.subscribe((e) => heard.push(JSON.stringify(e.payload)));
    store.append([
      ev({ type: "run.created", run_id: "run_1", task_id: null, payload: { workspace_id: "ws_1", prompt: `use ${secret} for the api`, budget: 2, adapter: "claude-code", profile: "implementer", allow_commands: [`curl -H "x: ${secret}"`] } }),
    ]);
    const run = store.getRun("run_1")!;
    expect(run.prompt).toBe("use [REDACTED] for the api");
    expect(run.allow_commands[0]).toContain("[REDACTED]");
    expect(JSON.stringify(store.events({}))).not.toContain("abcdefghijklmnopqrstuv");
    expect(heard.join("")).not.toContain("abcdefghijklmnopqrstuv");
    expect(store.verifyChain().ok).toBe(true);
    store.rebuildProjections();
    expect(store.getRun("run_1")?.prompt).toBe("use [REDACTED] for the api");
  });

  it("does not touch the names the store keeps: a branch, a path, a flow name", () => {
    store.append([project()]);
    const name = "manta/run_01jabcdefghijklmnopqr/task-implementation-details";
    store.append([ev({ type: "workspace.created", run_id: null, task_id: null, payload: { workspace_id: "ws_1", project_id: "prj_1", name: "main", kind: "worktree", path: "/wt/risk-assessment-for-the-new-release", branch: name } })]);
    expect(store.getWorkspace("ws_1")).toMatchObject({ branch: name, path: "/wt/risk-assessment-for-the-new-release" });
  });

  it("keeps a run's prompt as written in its own table, survives a rebuild, and forgets it on request", () => {
    store.append([project(), workspace(), run()]);
    expect(store.rawPrompt("run_1")).toBeUndefined();
    store.setRawPrompt("run_1", `the real ${secret}`);
    store.rebuildProjections();
    expect(store.rawPrompt("run_1")).toBe(`the real ${secret}`);
    store.dropRawPrompt("run_1");
    expect(store.rawPrompt("run_1")).toBeUndefined();
  });
});
