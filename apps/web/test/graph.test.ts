// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import type { FlowDef, Run, Task } from "../src/api/types.ts";
import RunGraph from "../src/components/RunGraph.vue";
import { buildGraph, logLines, runStats } from "../src/lib/graph.ts";

const flow: FlowDef = {
  metadata: { name: "task" },
  params: { max_fix_iterations: { default: 3 } },
  nodes: [
    { id: "implement_loop", type: "loop", max_iterations: "${{ params.max_fix_iterations }}", until: "${{ nodes.verify.outputs.passed }}", body: [{ id: "implement", type: "agent", profile: "implementer" }, { id: "verify", type: "action", uses: "verification.run" }] },
  ],
  edges: ["implement_loop"],
};
const run = (over: Partial<Run> = {}): Run => ({ id: "run_1", name: "calm-manta", status: "executing", workspace_id: "ws_1", prompt: "p", budget: 5, cost_total: 0.25, plan_cost: 0, adapter: "claude-code", profile: "implementer", flow_name: "task", autonomy_level: 2, created_at: "", updated_at: "", ended_at: null, ...over });
const task = (over: Partial<Task> = {}): Task => ({ id: "t1", run_id: "run_1", node_id: "implement", type: "agent", status: "succeeded", attempt: 1, max_attempts: 2, profile: "implementer", adapter: "claude-code", cost: 0, summary: "ok", error: null, iteration: 1, stage: "executing", uses: null, last_activity: null, inputs: null, outputs: { changed_files: ["a.ts", "b.ts"] }, updated_at: "", ...over });
const verify = (over: Partial<Task> = {}): Task => task({ id: "v1", node_id: "verify", type: "action", profile: "action", uses: "verification.run", outputs: { passed: true, blocking_failures: [] }, ...over });
const edge = (g: ReturnType<typeof buildGraph>, id: string) => g.edges.find((e) => e.id === id)!;

describe("buildGraph", () => {
  it("lays the chain out left to right: hub, the loop's body, the result", () => {
    const g = buildGraph(flow, run({ status: "created" }), []);
    expect(g.cards.map((c) => c.id)).toEqual(["implement", "verify"]);
    expect(g.cards[0]!.x).toBeLessThan(g.cards[1]!.x);
    expect(g.hub.cx).toBeLessThan(g.cards[0]!.x);
    expect(g.end.cx).toBeGreaterThan(g.cards[1]!.x);
    expect(g.groups).toHaveLength(1);
    expect(g.groups[0]!).toMatchObject({ title: "implement loop", round: "up to 3 rounds", until: "nodes.verify.outputs.passed" });
    expect(g.edges.map((e) => e.id)).toEqual(["hub->implement", "implement->verify", "verify->end", "implement_loop:again"]);
    expect(g.width).toBeGreaterThan(g.end.cx); // the result's text fits inside the picture
  });

  it("shows nothing started as waiting, with every edge idle", () => {
    const g = buildGraph(flow, run({ status: "created" }), []);
    expect(g.cards.map((c) => c.status.label)).toEqual(["Waiting", "Waiting"]);
    expect(g.edges.every((e) => e.state === "idle")).toBe(true);
    expect(g.end.status.label).toBe("Waiting");
  });

  it("makes the edge into a working node active, and the ones behind it done", () => {
    const g = buildGraph(flow, run(), [task({ status: "running", summary: null, last_activity: "Edit cli.js", outputs: null })]);
    expect(g.cards[0]).toMatchObject({ status: { label: "Running", tone: "active" }, activity: "Edit cli.js" });
    expect(edge(g, "hub->implement").state).toBe("active");
    expect(edge(g, "implement->verify").state).toBe("idle");
    const next = buildGraph(flow, run({ status: "verifying" }), [task(), verify({ status: "running", outputs: null })]);
    expect(edge(next, "hub->implement").state).toBe("done");
    expect(edge(next, "implement->verify").state).toBe("active");
  });

  it("counts rounds, and reads a failed check by what it found", () => {
    const tasks = [task(), verify({ outputs: { passed: false, blocking_failures: ["x"] } }), task({ id: "t2", iteration: 2, status: "running", summary: null, outputs: null }), ];
    const g = buildGraph(flow, run(), tasks);
    expect(g.groups[0]!.round).toBe("round 2 of 3");
    expect(g.cards.find((c) => c.id === "implement")!).toMatchObject({ runs: 2, status: { label: "Running" } });
    expect(g.cards.find((c) => c.id === "verify")!.status).toMatchObject({ label: "Checks failed", tone: "danger" });
    expect(edge(g, "implement_loop:again").state).toBe("active"); // the way back is in use
  });

  it("ends in done, failed, cancelled or over budget, by the run's status", () => {
    const end = (status: Run["status"]) => buildGraph(flow, run({ status }), [task(), verify()]).end.status.label;
    expect([end("done"), end("failed"), end("cancelled"), end("budget_exceeded"), end("executing")]).toEqual(["Done", "Failed", "Cancelled", "Over budget", "Waiting"]);
    expect(edge(buildGraph(flow, run({ status: "done" }), [task(), verify()]), "verify->end").state).toBe("done");
  });

  it("resolves a loop's limit from a number, a parameter, or says it does not know", () => {
    const loop = (max: number | string) => buildGraph({ ...flow, nodes: [{ ...flow.nodes[0]!, max_iterations: max }] }, run(), []).groups[0]!.round;
    expect([loop(5), loop("${{ params.max_fix_iterations }}"), loop("${{ something.else }}")]).toEqual(["up to 5 rounds", "up to 3 rounds", "up to ? rounds"]);
  });

  it("copes with a flow without loops, and with a one-node loop", () => {
    const plain = buildGraph({ ...flow, nodes: [{ id: "implement", type: "agent", profile: "implementer" }], edges: ["implement"] }, run(), []);
    expect(plain.groups).toHaveLength(0);
    expect(plain.edges.map((e) => e.id)).toEqual(["hub->implement", "implement->end"]);
    const single = buildGraph({ ...flow, nodes: [{ ...flow.nodes[0]!, body: [flow.nodes[0]!.body![0]!] }] }, run(), []);
    expect(edge(single, "implement_loop:again").d).toMatch(/^M/); // a self-loop is drawn, not a crash
  });

  it("ignores a trigger node, which never runs a task", () => {
    const g = buildGraph({ ...flow, nodes: [{ id: "start", type: "trigger" }, ...flow.nodes], edges: ["start", "implement_loop"] }, run(), []);
    expect(g.cards.map((c) => c.id)).toEqual(["implement", "verify"]);
  });
});

describe("runStats", () => {
  it("sums up a run: rounds, files in the last attempt, the last check, the cost", () => {
    const s = runStats(run({ cost_total: 1.5 }), [task(), verify({ outputs: { passed: false } }), task({ id: "t2", iteration: 2, outputs: { changed_files: ["a.ts"] } }), verify({ id: "v2", iteration: 2 })]);
    expect(s).toEqual({ rounds: 2, files: 1, checks: "passed", cost: 1.5 });
    expect(runStats(run(), [])).toEqual({ rounds: 0, files: 0, checks: "not run", cost: 0.25 });
  });
});

describe("RunGraph", () => {
  const mountGraph = (tasks: Task[], r = run()) => mount(RunGraph, { props: { flow, run: r, tasks } });

  it("draws a card per node with its state as a word, never colour alone", () => {
    const w = mountGraph([task(), verify()], run({ status: "done" }));
    const nodes = w.findAll(".gnode");
    expect(nodes).toHaveLength(2);
    expect(nodes[0]!.text()).toContain("✓ Succeeded");
    expect(nodes[1]!.text()).toContain("Checks passed");
    expect(nodes[0]!.attributes("aria-label")).toBe("implement: Succeeded");
    expect(w.find(".gend").text()).toContain("Done");
    expect(w.find(".mesh-summary").text()).toMatch(/2 files.*1.*passed/);
    expect(w.html()).not.toContain("style="); // the daemon's CSP forbids inline styles
  });

  it("opens the tasks of a node on click and on Enter, and closes them again", async () => {
    const w = mountGraph([task({ summary: "Added the flag" }), verify()]);
    expect(w.find(".graph-detail").exists()).toBe(false);
    await w.findAll(".gnode")[0]!.trigger("click");
    expect(w.find(".graph-detail").text()).toContain("Added the flag");
    expect(w.findAll(".gnode")[0]!.attributes("aria-pressed")).toBe("true");
    await w.findAll(".gnode")[0]!.trigger("click");
    expect(w.find(".graph-detail").exists()).toBe(false);
    await w.findAll(".gnode")[1]!.trigger("keydown", { key: "Enter" });
    expect(w.find(".graph-detail").text()).toContain("verify");
  });

  it("says how many times a node ran", () => {
    const w = mountGraph([task(), verify({ outputs: { passed: false } }), task({ id: "t2", iteration: 2 })]);
    expect(w.findAll(".gnode")[0]!.text()).toContain("×2");
    expect(w.findAll(".gnode")[0]!.attributes("aria-label")).toContain("ran 2 times");
  });

  it("feeds the core from a prompt and a workspace, left of it", () => {
    const g = buildGraph(flow, run(), [task()]);
    expect(g.inputs.map((i) => i.id)).toEqual(["prompt", "workspace"]);
    expect(g.inputs.every((i) => i.x + i.w < g.hub.cx - g.hub.r)).toBe(true);
    expect(g.feeds.map((e) => e.id)).toEqual(["prompt->hub", "workspace->hub"]);
    expect(g.feeds.every((e) => /^M[\d. -]+C/.test(e.d))).toBe(true); // curves
    expect(buildGraph(flow, run(), []).feeds.every((e) => e.state === "idle")).toBe(true);
    expect(buildGraph(flow, run({ status: "done" }), [task(), verify()]).feeds.every((e) => e.state === "done")).toBe(true);
  });

  it("draws sparks on the edges that carry work, and a headline for the result", () => {
    const busy = mountGraph([task({ status: "running", last_activity: "Edit cli.js" })]);
    expect(busy.findAll("animateMotion").length).toBeGreaterThan(0);
    const done = mountGraph([task(), verify()], run({ status: "done" }));
    expect(done.text()).toContain("RUN COMPLETE");
    expect(done.find(".gend").text()).toContain("Done");
    expect(done.find(".mesh-log").exists()).toBe(true);
  });

  it("turns tasks into log lines, oldest first, with the first line of the error or summary", () => {
    const lines = logLines([task({ id: "b", updated_at: "2026-12-09T10:00:05Z", summary: "second\nmore" }), task({ id: "a", updated_at: "2026-12-09T10:00:01Z", status: "running", last_activity: "Edit cli.js" })]);
    expect(lines.map((l) => l.id)).toEqual(["a", "b"]);
    expect(lines[0]!.at).toBe("10:00:01");
    expect(lines[0]!.text).toContain("Edit cli.js");
    expect(lines[1]!.text).toContain("second");
    expect(lines[1]!.text).not.toContain("more");
  });
});
