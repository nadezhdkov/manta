// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory, createRouter } from "vue-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FlowDef, Run, Task } from "../src/api/types.ts";

const Api = vi.hoisted(() => ({ runs: vi.fn(), workspaces: vi.fn(), projects: vi.fn(), approvals: vi.fn(), check: vi.fn() }));
vi.mock("../src/api/client.ts", async (original) => ({ ...(await original<typeof import("../src/api/client.ts")>()), Api }));

import App from "../src/App.vue";
import FlowStrip from "../src/components/FlowStrip.vue";
import RunSummary from "../src/components/RunSummary.vue";
import { recentFrom } from "../src/lib/recent.ts";
import { closePalette, palette } from "../src/palette.ts";
import { session } from "../src/state.ts";
import { setTheme } from "../src/themes.ts";

const run = (over: Partial<Run> = {}): Run => ({ id: "run_1", name: "calm-manta", status: "done", workspace_id: "ws_1", prompt: "add a flag", budget: 5, cost_total: 0.5, plan_cost: 0, adapter: "claude-code", profile: "implementer", flow_name: "task", autonomy_level: 2, created_at: "2026-12-09T10:00:00Z", updated_at: "2026-12-09T10:00:00Z", ended_at: null, ...over });
const task = (over: Partial<Task> = {}): Task => ({ id: "t1", run_id: "run_1", node_id: "implement", type: "agent", status: "succeeded", attempt: 1, max_attempts: 2, profile: "implementer", adapter: "claude-code", cost: 0, summary: "ok", error: null, iteration: 1, stage: "executing", uses: null, last_activity: null, inputs: null, outputs: { changed_files: ["a.ts", "b.ts"] }, updated_at: "", ...over });
const flow: FlowDef = { metadata: { name: "task" }, params: {}, nodes: [{ id: "implement_loop", type: "loop", body: [{ id: "implement", type: "agent", profile: "implementer" }, { id: "verify", type: "action", uses: "verification.run" }] }], edges: ["implement_loop"] };

const page = { template: "<div>page</div>" };
const routerFor = () =>
  createRouter({
    history: createMemoryHistory(),
    routes: ["home", "workspaces", "devices", "settings", "agents", "flows", "inbox", "overview"].map((name) => ({ path: name === "home" ? "/" : `/${name}`, name, component: page })).concat([{ path: "/runs/:runRef", name: "run", component: page }, { path: "/workspaces/:workspaceId", name: "project", component: page }, { path: "/sign-in", name: "sign-in", component: page }]),
  });

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  closePalette();
  Object.assign(session, { signedIn: true, role: "owner", deviceId: null });
  Api.runs.mockResolvedValue([run(), run({ id: "run_2", name: "iron-conch", workspace_id: "ws_2", updated_at: "2026-12-09T11:00:00Z" }), run({ id: "run_3", name: "chatty", flow_name: "chat", workspace_id: "ws_3" })]);
  Api.workspaces.mockResolvedValue([{ id: "ws_1" }, { id: "ws_2" }, { id: "ws_3" }]);
  Api.approvals.mockResolvedValue([]);
});

describe("the shell", () => {
  it("has a top bar with the sections, a sidebar with New run and the recent workspaces (newest first, no chat turns)", async () => {
    const router = routerFor();
    await router.push("/");
    const w = mount(App, { global: { plugins: [router] } });
    await flushPromises();
    expect(w.findAll(".rail a").map((a) => a.attributes("aria-label"))).toEqual(["New run", "Runs", "Workspaces", "Overview", "Agents", "Flows", "GitHub Inbox", "Devices", "Settings"]);
    expect(w.find(".new-run").text()).toContain("New run");
    expect(w.findAll(".lights .light")).toHaveLength(3);
    expect(w.findAll(".side-recent a").map((a) => a.text())).toEqual(["iron-conch", "calm-manta"]);
    expect(w.find(".palette-btn").exists()).toBe(true);
  });

  it("shows only the brand when signed out", async () => {
    session.signedIn = false;
    const router = routerFor();
    await router.push("/sign-in");
    const w = mount(App, { global: { plugins: [router] } });
    await flushPromises();
    expect(w.find(".brand").exists()).toBe(true);
    expect(w.find(".sidebar").exists()).toBe(false);
    expect(w.find(".rail").exists()).toBe(false);
  });
});

describe("the command palette", () => {
  it("opens with Ctrl+K, filters, and runs the chosen command", async () => {
    const router = routerFor();
    await router.push("/");
    const w = mount(App, { attachTo: document.body, global: { plugins: [router] } });
    await flushPromises();
    expect(w.find(".palette").exists()).toBe(false);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true }));
    await flushPromises();
    expect(palette.open).toBe(true);
    expect(w.find(".palette").attributes("aria-modal")).toBe("true");

    await w.find(".palette-input").setValue("devices");
    expect(w.findAll(".palette-list li").map((l) => l.text())).toEqual(["Go to DevicesGo"]);
    await w.find(".palette-input").trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(router.currentRoute.value.name).toBe("devices");
    expect(palette.open).toBe(false);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true }));
    await flushPromises();
    await w.find(".palette-input").setValue("glass");
    await w.find(".palette-input").trigger("keydown", { key: "Enter" });
    expect(document.documentElement.dataset.theme).toBe("glass");
    setTheme("system");
    w.unmount();
  });

  it("closes on Escape and offers recent workspaces", async () => {
    const router = routerFor();
    await router.push("/");
    const w = mount(App, { attachTo: document.body, global: { plugins: [router] } });
    await flushPromises();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true }));
    await flushPromises();
    expect(w.findAll(".palette-list li").map((l) => l.text())).toContain("Open iron-conchRecent workspace");
    await w.find(".palette").trigger("keydown", { key: "Escape" });
    expect(palette.open).toBe(false);
    w.unmount();
  });
});

describe("recentFrom", () => {
  it("lists each live workspace once by its newest run, skipping chat turns and removed workspaces", () => {
    const runs = [run({ id: "a", name: "old", updated_at: "2026-12-09T09:00:00Z" }), run({ id: "b", name: "new", updated_at: "2026-12-09T12:00:00Z" }), run({ id: "c", name: "talk", flow_name: "chat", updated_at: "2026-12-09T13:00:00Z" }), run({ id: "d", name: "gone", workspace_id: "ws_9" })];
    expect(recentFrom(runs, new Set(["ws_1"])).map((r) => r.name)).toEqual(["new"]);
    expect(recentFrom(runs, new Set(["ws_1", "ws_9"]), 1)).toHaveLength(1);
  });
});

describe("the flow strip and the run summary", () => {
  it("draws the steps in order with their state, and counts files, rounds and cost", () => {
    const tasks = [task(), task({ id: "t2", node_id: "verify", type: "action", profile: "action", outputs: { passed: true } })];
    const strip = mount(FlowStrip, { props: { flow, run: run(), tasks } });
    expect(strip.findAll(".flow-step .flow-node").map((n) => n.find("span").text())).toEqual(["Implement", "Verify"]);
    expect(strip.find(".flow-end").classes()).toContain("tone-ok");
    const summary = mount(RunSummary, { props: { run: run({ cost_total: 0, budget: 5 }), tasks } });
    expect(summary.text()).toContain("2 files");
    expect(summary.text()).toContain("1 round");
    expect(summary.text()).toContain("$0.00 / $5.00");
  });
});

describe("signing in from the address (make start)", () => {
  it("takes #token out of the address bar and signs in with it; a wrong one is ignored", async () => {
    const { signInFromAddress } = await import("../src/state.ts");
    const check = Api.check;
    check.mockResolvedValue({ role: "owner" } as never);
    window.history.replaceState(null, "", "/sign-in#token=abc%2B1");
    await signInFromAddress();
    expect(window.location.hash).toBe("");
    expect(check).toHaveBeenCalledWith("abc+1");
    check.mockRejectedValue(new Error("401"));
    window.history.replaceState(null, "", "/#token=bad");
    await signInFromAddress();
    expect(window.location.hash).toBe("");
    window.history.replaceState(null, "", "/");
    check.mockClear();
    await signInFromAddress();
    expect(check).not.toHaveBeenCalled();
  });
});

import { groupProjects } from "../src/lib/recent.ts";
describe("groupProjects", () => {
  const prj = (id: string, name: string, removed_at: string | null = null) => ({ id, name, repo: null, path: `/p/${name}`, added_at: "2026-01-01T00:00:00Z", removed_at });
  const ws = (id: string, project_id: string, over: Record<string, unknown> = {}) => ({ id, project_id, name: id, kind: "worktree" as const, path: "/w", branch: null, base_commit: null, holder: "agent" as const, created_at: "2026-01-01T00:00:00Z", deleted_at: null, ...over });
  it("lists projects by name with their live workspaces, newest first, branch as label", () => {
    const tree = groupProjects(
      [prj("p2", "zeta"), prj("p1", "alpha"), prj("p3", "gone", "2026-02-01T00:00:00Z")],
      [ws("w1", "p1", { branch: "manta/a", created_at: "2026-01-01T00:00:00Z" }), ws("w2", "p1", { created_at: "2026-01-02T00:00:00Z" }), ws("w3", "p1", { deleted_at: "x" }), ws("w4", "p2")],
      [run({ workspace_id: "w1", status: "executing", updated_at: "2026-01-03T00:00:00Z" }), run({ id: "c", workspace_id: "w2", status: "failed", flow_name: "chat" })],
    );
    expect(tree.map((p) => p.name)).toEqual(["alpha", "zeta"]);
    expect(tree[0]!.workspaces.map((w) => [w.id, w.label, w.status])).toEqual([["w2", "w2", null], ["w1", "manta/a", "executing"]]);
    expect(tree[0]!.active).toBe(true);
    expect(tree[1]!.active).toBe(false);
  });
});
