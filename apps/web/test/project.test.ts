// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory, createRouter } from "vue-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Approval, Run, RunDetail, Task, Workspace } from "../src/api/types.ts";

const Api = vi.hoisted(() => ({ workspaces: vi.fn(), runs: vi.fn(), run: vi.fn(), openCode: vi.fn(), decide: vi.fn(), cancel: vi.fn() }));
vi.mock("../src/api/client.ts", async (original) => ({ ...(await original<typeof import("../src/api/client.ts")>()), Api }));

import { ApiError } from "../src/api/client.ts";
import { stopLive } from "../src/state.ts";
import ProjectView from "../src/views/ProjectView.vue";

const ws = (over: Partial<Workspace> = {}): Workspace => ({ id: "ws_1", project_id: "prj_1", name: "task", kind: "worktree", path: "/w/run_1", branch: "manta/run_1/task", base_commit: "abc", holder: "run_1", created_at: "2026-12-09T10:00:00Z", deleted_at: null, ...over }) as Workspace;
const run = (over: Partial<Run> = {}): Run => ({ id: "run_1", name: "calm-manta", status: "executing", workspace_id: "ws_1", prompt: "add a flag", budget: 5, cost_total: 0.5, plan_cost: 0, adapter: "claude-code", profile: "implementer", flow_name: "task", autonomy_level: 2, created_at: "2026-12-09T10:00:00Z", updated_at: "2026-12-09T10:00:00Z", ended_at: null, ...over });
const task = (over: Partial<Task> = {}): Task => ({ id: "t1", run_id: "run_1", node_id: "implement", type: "agent", status: "running", attempt: 1, max_attempts: 2, profile: "implementer", adapter: "claude-code", cost: 0, summary: null, error: null, iteration: 1, stage: "executing", uses: null, last_activity: "Edit cli.js", inputs: null, outputs: null, updated_at: "", ...over });
const approval = (): Approval => ({ id: "apr_1", run_id: "run_1", task_id: "t2", action: "verification.run", resource: "verification.run", reason: "autonomy below 2", summary: "Run verification", status: "pending", choices: null, created_at: "" });
const detail = (over: Partial<RunDetail> = {}): RunDetail => ({ run: run(), workspace: ws(), tasks: [task()], approvals: [], ...over });

const router = () => createRouter({ history: createMemoryHistory(), routes: [{ path: "/workspaces", name: "workspaces", component: { template: "<div/>" } }, { path: "/runs/:runRef", name: "run", component: { template: "<div/>" } }, { path: "/workspaces/:workspaceId", name: "project", component: ProjectView, props: true }] });
const mounted: Array<{ unmount: () => void }> = [];
const open = async (id = "ws_1") => {
  const r = router();
  await r.push(`/workspaces/${id}`);
  const wrapper = mount(ProjectView, { props: { workspaceId: id }, global: { plugins: [r], stubs: { EditorPane: { template: '<div class="own-editor-stub"></div>' } } } });
  mounted.push(wrapper);
  await flushPromises();
  return wrapper;
};
const screen = (matches: boolean) => vi.stubGlobal("matchMedia", () => ({ matches, addEventListener: () => {}, removeEventListener: () => {} }));

beforeEach(() => {
  localStorage.clear();
  for (const fn of Object.values(Api)) fn.mockReset();
  Api.workspaces.mockResolvedValue([ws()]);
  Api.runs.mockResolvedValue([run()]);
  Api.run.mockResolvedValue(detail());
  Api.openCode.mockResolvedValue({ url: "/code/ws_1/" });
  stopLive();
  screen(true);
});
afterEach(() => {
  for (const w of mounted.splice(0)) w.unmount(); // a left-over view would keep reacting to the next test's theme changes
  vi.unstubAllGlobals();
});

describe("ProjectView", () => {
  it("embeds the workspace's editor and shows the agents beside it", async () => {
    const w = await open();
    expect(Api.openCode).toHaveBeenCalledWith("ws_1", expect.objectContaining({ scheme: expect.stringMatching(/dark|light/), tokens: expect.objectContaining({ accent: expect.any(String) }) }));
    const frame = w.find("iframe");
    expect(frame.attributes("src")).toBe("/code/ws_1/");
    expect(frame.attributes("title")).toBe("VS Code");
    expect(w.text()).toContain("manta/run_1/task");
    expect(w.find("aside").text()).toContain("calm-manta");
    expect(w.find("aside").text()).toContain("Working");
    expect(w.find("aside").text()).toContain("Edit cli.js"); // what the agent is doing now
  });

  it("repaints the open editor when the theme changes", async () => {
    const { setTheme } = await import("../src/themes.ts");
    setTheme("manta-dark");
    await open();
    Api.openCode.mockClear();
    setTheme("everest");
    await flushPromises();
    expect(Api.openCode).toHaveBeenCalledTimes(1);
    expect(Api.openCode.mock.calls[0]![1]).toMatchObject({ scheme: "light" });
  });

  it("follows the latest run in the workspace", async () => {
    Api.runs.mockResolvedValue([run({ id: "run_old", name: "old-one", updated_at: "2026-12-08T10:00:00Z" }), run({ id: "run_new", name: "new-one", updated_at: "2026-12-09T11:00:00Z" }), run({ id: "run_x", name: "elsewhere", workspace_id: "ws_2", updated_at: "2026-12-09T12:00:00Z" })]);
    await open();
    expect(Api.run).toHaveBeenCalledWith("run_new");
  });

  it("lets the owner decide an approval from the panel", async () => {
    Api.run.mockResolvedValue(detail({ approvals: [approval()] }));
    Api.decide.mockResolvedValue({});
    const w = await open();
    expect(w.text()).toContain("Needs your approval");
    await w.findAll("button").find((b) => b.text() === "Approve")!.trigger("click");
    expect(Api.decide).toHaveBeenCalledWith("apr_1", "approved");
  });

  it("says why the editor did not start, and tries again on request", async () => {
    localStorage.setItem("manta.editor", "vscode"); // "auto" would fall back to Manta's own editor, tested below
    Api.openCode.mockRejectedValueOnce(new ApiError(503, "editor_not_installed", "the VS Code server is not installed at /x; run `make vscode-install`"));
    const w = await open();
    expect(w.find("iframe").exists()).toBe(false);
    expect(w.find('[role="alert"]').text()).toContain("not installed");
    await w.findAll("button").find((b) => b.text() === "Try again")!.trigger("click");
    await flushPromises();
    expect(w.find("iframe").attributes("src")).toBe("/code/ws_1/");
  });

  it("uses Manta's own editor where VS Code cannot start, and the switch picks one for good", async () => {
    Api.openCode.mockRejectedValue(new ApiError(503, "editor_not_installed", "the VS Code server is not installed"));
    const w = await open();
    expect(w.find(".own-editor-stub").exists()).toBe(true);
    expect(w.text()).toContain("VS Code could not start here");
    const sw = () => w.findAll("button").find((b) => b.text() === "Use VS Code")!;
    Api.openCode.mockResolvedValue({ url: "/code/ws_1/" });
    await sw().trigger("click");
    await flushPromises();
    expect(localStorage.getItem("manta.editor")).toBe("vscode");
    expect(w.find("iframe").attributes("src")).toBe("/code/ws_1/");
    await w.findAll("button").find((b) => b.text() === "Use Manta editor")!.trigger("click");
    expect(localStorage.getItem("manta.editor")).toBe("manta");
    expect(w.find(".own-editor-stub").exists()).toBe(true);
    expect(w.text()).not.toContain("VS Code could not start");
  });

  it("gives a phone the panel only: the editor is for a computer", async () => {
    screen(false);
    const w = await open();
    expect(Api.openCode).not.toHaveBeenCalled();
    expect(w.find("iframe").exists()).toBe(false);
    expect(w.find("aside").text()).toContain("calm-manta");
  });

  it("says so when the workspace does not exist", async () => {
    Api.workspaces.mockResolvedValue([ws({ id: "other" })]);
    const w = await open("ws_1");
    expect(w.find('[role="alert"]').text()).toContain("does not exist");
  });

  it("copes with a workspace nobody has run in", async () => {
    Api.runs.mockResolvedValue([]);
    const w = await open();
    expect(w.find("aside").text()).toContain("No run in this workspace yet");
  });
});
