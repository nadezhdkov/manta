import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentRuntime, PROFILES } from "@manta/agent-runtime";
import type { Actor, AgentAdapter, TaskContext, TaskResult } from "@manta/contracts";
import { EventStore } from "@manta/event-store";
import { parseFlow } from "@manta/flow-engine";
import { PolicyEngine } from "@manta/policy";
import { describe, expect, it } from "vitest";
import { Orchestrator } from "../src/index.ts";
import { parseTeamPlan } from "../src/team.ts";

const user: Actor = { kind: "user", via: "cli" };
const teamFlow = parseFlow(readFileSync(new URL("../../../flows/team.yaml", import.meta.url), "utf8"), "flows/team.yaml");
const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } }).trim();
const plan = (p: object) => `Here is the plan.\n\`\`\`manta-plan\n${JSON.stringify(p)}\n\`\`\``;
const done = (summary: string): TaskResult => ({ status: "succeeded", summary, artifacts: [], claims: [], usage: [] });
const failed = (): TaskResult => ({ status: "failed", summary: "could not do it", artifacts: [], claims: [], usage: [], error: { kind: "fatal", message: "nope" } });

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "manta-team-repo-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "check.js"), `process.exit(require("fs").existsSync("ok.txt") ? 0 : 1)\n`);
  mkdirSync(join(dir, ".manta"));
  writeFileSync(join(dir, ".manta/project.yaml"), `verify:\n  - name: ok-file\n    run: ${process.execPath} check.js\n    required: true\n`);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

type Handler = (ctx: TaskContext, call: { lead: number; member: number }) => TaskResult;
function setup(handler: Handler, autonomy?: number) {
  const store = new EventStore(":memory:");
  const seen: TaskContext[] = [];
  const calls = { lead: 0, member: 0 };
  const adapter: AgentAdapter = {
    id: "fake",
    capabilities: () => ({ streaming: true, ownTools: true, resumable: true, enforcement: "exact", billing: "metered" }),
    healthcheck: async () => ({ ok: true, detail: "" }),
    run: async (ctx) => {
      seen.push(ctx);
      ctx.profile.id === "lead" ? calls.lead++ : calls.member++;
      return handler(ctx, calls);
    },
    cancel: async () => {},
    stopAll: async () => {},
  };
  const orch = new Orchestrator({
    store,
    runtime: new AgentRuntime({ adapters: new Map([[adapter.id, adapter]]), publish: (e) => void store.append([e]) }),
    policy: new PolicyEngine(),
    flows: new Map([["team", teamFlow]]),
    adapters: ["fake"],
    defaultAdapter: "fake",
    home: mkdtempSync(join(tmpdir(), "manta-team-home-")),
    verifyTimeoutMs: 10_000,
    ...(autonomy !== undefined ? { defaultAutonomy: autonomy } : {}),
  });
  store.append([{ type: "project.added", run_id: null, task_id: null, actor: user, payload: { project_id: "prj_1", name: "demo", repo: null, path: repo() } }]);
  return { store, orch, seen };
}
const start = (orch: Orchestrator) => orch.startRun({ project_id: "prj_1", prompt: "build the thing", flow: "team" }, user);
const write = (ctx: TaskContext, file: string) => writeFileSync(join(ctx.workspace.path, file), "x");

describe("parseTeamPlan", () => {
  const ok = (p: object) => parseTeamPlan(plan(p));
  it("reads a plan and orders members by their dependencies", () => {
    const r = ok({ done: false, summary: "s", members: [{ id: "b", goal: "second", depends_on: ["a"] }, { id: "a", goal: "first" }] });
    expect(r.ok && r.plan.members.map((m) => m.id)).toEqual(["a", "b"]);
    expect(ok({ done: true, summary: "all done" })).toMatchObject({ ok: true, plan: { done: true, members: [] } });
  });
  it("takes the last plan block, so a quoted example earlier in the answer does not count", () => {
    const text = `${plan({ done: false, members: [{ id: "x", goal: "example" }] })}\nOn second thought:\n${plan({ done: true })}`;
    expect(parseTeamPlan(text)).toMatchObject({ ok: true, plan: { done: true } });
  });
  it("refuses what is not a valid plan", () => {
    const bad = (p: object | string, why: RegExp) => {
      const r = typeof p === "string" ? parseTeamPlan(p) : ok(p);
      expect(r.ok).toBe(false);
      expect(!r.ok && r.error).toMatch(why);
    };
    bad("no block here", /no ```manta-plan/);
    bad("```manta-plan\n{nope\n```", /not valid JSON/);
    bad({ done: false }, /at least one member/);
    bad({ done: true, members: [{ id: "a", goal: "g" }] }, /done cannot list/);
    bad({ done: false, members: [{ id: "a", goal: "g" }, { id: "a", goal: "h" }] }, /used twice/);
    bad({ done: false, members: [{ id: "a", goal: "g", depends_on: ["zz"] }] }, /unknown member/);
    bad({ done: false, members: [{ id: "a", goal: "g", depends_on: ["b"] }, { id: "b", goal: "h", depends_on: ["a"] }] }, /cycle/);
    bad({ done: false, members: Array.from({ length: 7 }, (_, i) => ({ id: `m${i}`, goal: "g" })) }, /at most 6/);
    bad({ done: false, members: [{ id: "Bad-Id", goal: "g" }] }, /ids are lowercase/);
    bad({ done: false, members: [{ id: "a", goal: "x".repeat(2001) }] }, /goal must be/);
    bad({ done: false, members: [{ id: "a", goal: "g", run: "rm -rf /" }] }, /unknown member field/);
    bad({ done: false, command: "x", members: [{ id: "a", goal: "g" }] }, /unknown field/);
  });
});

describe("a run of the team Flow", () => {
  it("the lead plans, members run in order in one workspace, the lead sees their results and ends it", async () => {
    const { store, orch, seen } = setup((ctx, c) => {
      if (ctx.profile.id === "lead") {
        return c.lead === 1
          ? done(plan({ done: false, summary: "two steps", members: [{ id: "second", goal: "write b.txt", depends_on: ["first"] }, { id: "first", goal: "write ok.txt" }] }))
          : done(plan({ done: true, summary: "all done" }));
      }
      write(ctx, ctx.instructions.includes("write ok.txt") ? "ok.txt" : "b.txt");
      return done(`finished ${ctx.instructions.includes("write ok.txt") ? "first" : "second"}`);
    });
    const run = await start(orch);
    await orch.drive(run.id);
    expect(store.getRun(run.id)?.status).toBe("done");
    const members = seen.filter((c) => c.profile.id === "implementer");
    expect(members).toHaveLength(2);
    expect(members[0]!.instructions).toContain("write ok.txt"); // dependency order
    expect(members[1]!.instructions).toContain("member first: succeeded"); // the second sees the first's result, as data
    expect(members[1]!.workspace.path).toBe(members[0]!.workspace.path);
    const leads = seen.filter((c) => c.profile.id === "lead");
    expect(leads).toHaveLength(2);
    expect(PROFILES.get("lead")?.edits).toBe(false); // the lead plans, it never edits
    expect(leads[1]!.instructions).toContain("member second: succeeded"); // the lead's next turn reads the results
    const finished = store.events({ runId: run.id }).filter((e) => e.type === "team.member_finished").map((e) => (e.payload as { member_id: string; status: string }).member_id);
    expect(finished).toEqual(["first", "second"]);
  });

  it("an answer without a valid plan is tried again; a member that fails goes back to the lead, who replans", async () => {
    const { store, orch, seen } = setup((ctx, c) => {
      if (ctx.profile.id === "lead") {
        if (c.lead === 1) return done("I think we should just do it."); // no plan block
        if (c.lead === 2) return done(plan({ done: false, members: [{ id: "try", goal: "first attempt" }] }));
        if (c.lead === 3) return done(plan({ done: false, members: [{ id: "again", goal: "second attempt" }] }));
        return done(plan({ done: true }));
      }
      if (ctx.instructions.includes("first attempt")) return failed();
      write(ctx, "ok.txt");
      return done("worked");
    });
    const run = await start(orch);
    await orch.drive(run.id);
    expect(store.getRun(run.id)?.status).toBe("done");
    const leads = seen.filter((c) => c.profile.id === "lead");
    expect(leads).toHaveLength(4);
    expect(leads[2]!.instructions).toContain("member try: failed");
    expect(store.events({ runId: run.id }).filter((e) => e.type === "team.member_finished").map((e) => (e.payload as { status: string }).status)).toEqual(["failed", "succeeded"]);
  });

  it("a lead that says it is done is not believed: the checks must pass at the end", async () => {
    const { store, orch } = setup((ctx) => (ctx.profile.id === "lead" ? done(plan({ done: true, summary: "claims done, nothing changed" })) : done("x")));
    const run = await start(orch);
    await orch.drive(run.id);
    expect(store.getRun(run.id)?.status).toBe("failed"); // the lead said done but ok.txt does not exist: the final check fails the run
  });

  it("below autonomy 2 the plan waits for approval, naming the members; an agent cannot be its own approver", async () => {
    const { store, orch, seen } = setup((ctx, c) => (ctx.profile.id === "lead" ? done(c.lead === 1 ? plan({ done: false, members: [{ id: "api", goal: "write ok.txt" }] }) : plan({ done: true })) : (write(ctx, "ok.txt"), done("ok"))), 1);
    const run = await start(orch);
    await orch.drive(run.id);
    // autonomy 1: the lead itself (read-only) runs, the editing plan needs a person
    const pending = store.listApprovals("pending").filter((a) => a.action === "team.delegate");
    expect(pending).toHaveLength(1);
    expect(pending[0]!.summary).toContain("api: write ok.txt");
    expect(seen.filter((c) => c.profile.id === "implementer")).toHaveLength(0);
    orch.decide(pending[0]!.id, "approved", user);
    await orch.drive(run.id);
    expect(seen.filter((c) => c.profile.id === "implementer")).toHaveLength(1);
  });
});
