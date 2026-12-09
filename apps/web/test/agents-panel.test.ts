// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory, createRouter } from "vue-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FlowDef, MantaEvent, Run, RunDetail, Task } from "../src/api/types.ts";

const Api = vi.hoisted(() => ({ runEvents: vi.fn(), diff: vi.fn(), chat: vi.fn(), sendChat: vi.fn() }));
vi.mock("../src/api/client.ts", async (original) => ({ ...(await original<typeof import("../src/api/client.ts")>()), Api }));

import AgentsPanel from "../src/components/AgentsPanel.vue";
import FlowStrip from "../src/components/FlowStrip.vue";
import { flowSteps, stepState } from "../src/lib/flowsteps.ts";

const run = (over: Partial<Run> = {}): Run => ({ id: "run_1", name: "calm-manta", status: "executing", workspace_id: "ws_1", prompt: "add a flag", budget: 5, cost_total: 0.5, plan_cost: 0, adapter: "claude-code", profile: "implementer", flow_name: "task", autonomy_level: 2, created_at: "", updated_at: "2026-12-09T10:00:00Z", ended_at: null, ...over } as Run);
const task = (over: Partial<Task> = {}): Task => ({ id: "t1", run_id: "run_1", node_id: "implement", type: "agent", status: "succeeded", attempt: 1, max_attempts: 2, profile: "implementer", adapter: "claude-code", cost: 0, summary: "Added the flag", error: null, iteration: 1, stage: "executing", uses: null, last_activity: null, inputs: null, outputs: { changed_files: ["cli.js"] }, updated_at: "", ...over });
const flow: FlowDef = { metadata: { name: "task" }, params: {}, nodes: [{ id: "implement", type: "agent", profile: "implementer" }, { id: "verify", type: "action", uses: "verification.run" }], edges: ["implement", "verify"] } as FlowDef;
const detail = (tasks: Task[]): RunDetail => ({ run: run(), workspace: null as never, tasks, approvals: [] });
const ev = (type: string, payload: Record<string, unknown>, id: string, task_id: string | null = "t1"): MantaEvent => ({ id, seq: 1, ts: "2026-12-09T10:00:00Z", type, run_id: "run_1", task_id, actor: { kind: "system", component: "t" }, payload, schema_version: 1 } as MantaEvent);

const mountPanel = (props: Record<string, unknown> = {}) => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/runs/:runRef", name: "run", component: { template: "<div/>" } }] });
  return mount(AgentsPanel, { props: { workspaceId: "ws_1", runs: [run(), run({ id: "run_2", name: "iron-conch", status: "done" })], detail: detail([task(), task({ id: "t2", node_id: "verify", type: "action", status: "running", summary: "", outputs: null })]), flow, node: null, busy: false, actionError: "", ...props }, global: { plugins: [router] } });
};

beforeEach(() => {
  vi.resetAllMocks();
  Api.runEvents.mockResolvedValue([ev("task.progress", { message: "Editing cli.js" }, "e1"), ev("model.call.completed", { model: "m", cost: 0.1 }, "e2"), ev("policy.denied", { action: "git.push", reason: "not allowed" }, "e3")]);
  Api.diff.mockResolvedValue({ base: "abc", omitted: 0, files: [{ path: "cli.js", status: "modified", binary: false, additions: 7, deletions: 2, hunks: [], truncated: false }, { path: "README.md", status: "modified", binary: false, additions: 3, deletions: 0, hunks: [], truncated: false }] });
  Api.chat.mockResolvedValue([]);
});

describe("flowSteps", () => {
  it("lists the Flow's steps with their latest task, and says done / running / pending", () => {
    const steps = flowSteps(flow, [task(), task({ id: "t2", node_id: "verify", type: "action", status: "running" })]);
    expect(steps.map((s) => s.id)).toEqual(["implement", "verify"]);
    expect(steps.map(stepState)).toEqual(["done", "running"]);
    expect(stepState(flowSteps(flow, [])[0]!)).toBe("pending");
  });
});

describe("AgentsPanel", () => {
  it("has a tab per agent, the plan, the activity feed (progress and denials only) and the edited-files card from the diff", async () => {
    const w = mountPanel();
    await flushPromises();
    expect(w.findAll(".agent-tab").map((t) => t.text())).toEqual(["calm-manta", "iron-conch"]);
    expect(w.find(".agent-tab.on").text()).toBe("calm-manta");
    expect(w.findAll(".plan-step").map((s) => s.find(".plan-title").text())).toEqual(["Implement", "Verify"]);
    expect(w.findAll(".feed li").map((l) => l.find(".feed-text").text())).toEqual(["Editing cli.js", "Denied git.push: not allowed"]);
    expect(w.find(".edited h2").text()).toContain("Edited 2 files");
    expect(w.find(".edited .plus").text()).toBe("+10");
    expect(w.find(".edited .minus").text()).toBe("−2");
  });

  it("asks to switch agents, to show the diff, and shows a picked step's summary and files", async () => {
    const w = mountPanel({ node: "implement" });
    await flushPromises();
    expect(w.find(".step-detail").text()).toContain("Added the flag");
    expect(w.find(".step-detail").text()).toContain("cli.js");
    await w.findAll(".agent-tab")[1]!.trigger("click");
    expect(w.emitted("select-run")![0]).toEqual(["run_2"]);
    await w.find(".edited button").trigger("click");
    expect(w.emitted("review")).toHaveLength(1);
    await w.findAll(".plan-step")[1]!.trigger("click");
    expect(w.emitted("select-node")![0]).toEqual(["verify"]);
  });

  it("falls back to the file names the tasks reported when the diff is unavailable, without inventing counts", async () => {
    Api.diff.mockRejectedValue(new Error("no"));
    const w = mountPanel();
    await flushPromises();
    expect(w.find(".edited h2").text()).toBe("Edited 1 file");
    expect(w.find(".edited .plus").exists()).toBe(false);
    expect(w.find(".edited-path").text()).toBe("cli.js");
  });

  it("keeps Stop and approvals working", async () => {
    const approval = { id: "apr_1", run_id: "run_1", task_id: "t2", action: "verification.run", resource: "x", reason: "r", summary: "Run verification", status: "pending", choices: null, choice: null, created_at: "", decided_at: null };
    const w = mountPanel({ detail: { ...detail([task()]), approvals: [approval] } });
    await flushPromises();
    await w.find(".actions .primary").trigger("click");
    expect(w.emitted("decide")![0]).toEqual(["apr_1", "approved"]);
    await w.find("button.danger").trigger("click");
    expect(w.emitted("cancel")).toHaveLength(1);
  });
});

describe("FlowStrip steps are clickable", () => {
  it("emits the step id and marks the picked one", async () => {
    const w = mount(FlowStrip, { props: { flow, run: run(), tasks: [task()], selected: "implement" } });
    const nodes = w.findAll("button.flow-node");
    expect(nodes[0]!.classes()).toContain("picked");
    await nodes[1]!.trigger("click");
    expect(w.emitted("select")![0]).toEqual(["verify"]);
  });
});

import { longHex } from "../src/themes.ts";
describe("longHex", () => {
  it("expands the minifier's #fff so the daemon accepts the theme (Studio Light's surface)", () => {
    expect([longHex("#fff"), longHex("#0d9"), longHex("#ffffff"), longHex("red")]).toEqual(["#ffffff", "#00dd99", "#ffffff", "red"]);
  });
});
