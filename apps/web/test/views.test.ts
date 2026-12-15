// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory, createRouter } from "vue-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Approval, Project, Run, RunDetail, Task } from "../src/api/types.ts";

const Api = vi.hoisted(() => ({
  check: vi.fn(),
  projects: vi.fn(),
  addProject: vi.fn(),
  createProject: vi.fn(),
  projectsFolder: vi.fn(),
  workspaces: vi.fn(),
  runs: vi.fn(),
  run: vi.fn(),
  runEvents: vi.fn(),
  startRun: vi.fn(),
  startSession: vi.fn(),
  sendChat: vi.fn(),
  attachPicture: vi.fn(),
  cancel: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  flows: vi.fn(),
  approvals: vi.fn(),
  decide: vi.fn(),
  flow: vi.fn(),
  me: vi.fn(),
  pair: vi.fn(),
  startPairing: vi.fn(),
  devices: vi.fn(),
  revokeDevice: vi.fn(),
  grantDevice: vi.fn(),
}));
vi.mock("../src/api/client.ts", async (original) => ({ ...(await original<typeof import("../src/api/client.ts")>()), Api }));

import { ApiError, tokenStore } from "../src/api/client.ts";
import { session, signOut, stopLive } from "../src/state.ts";
import HomeView from "../src/views/HomeView.vue";
import RunView from "../src/views/RunView.vue";
import DevicesView from "../src/views/DevicesView.vue";
import SignInView from "../src/views/SignInView.vue";

const run = (over: Partial<Run> = {}): Run => ({ id: "run_1", name: "calm-manta", status: "executing", workspace_id: "ws_1", prompt: "add a flag", budget: 5, cost_total: 0.5, plan_cost: 0, adapter: "claude-code", profile: "implementer", flow_name: "task", autonomy_level: 2, created_at: "2026-12-08T12:00:00Z", updated_at: "2026-12-08T12:00:00Z", ended_at: null, ...over });
const task = (over: Partial<Task> = {}): Task => ({ id: "t1", run_id: "run_1", node_id: "implement", type: "agent", status: "succeeded", attempt: 1, max_attempts: 2, profile: "implementer", adapter: "claude-code", cost: 0, summary: "Added the flag", error: null, iteration: 1, stage: "executing", uses: null, last_activity: null, inputs: null, outputs: { changed_files: ["src/cli.ts"] }, updated_at: "", ...over });
const approval = (over: Partial<Approval> = {}): Approval => ({ id: "apr_1", run_id: "run_1", task_id: "t2", action: "verification.run", resource: "verification.run", reason: "autonomy below 2", summary: "Run verification.run in the workspace", status: "pending", choices: null, created_at: "", ...over });
const project: Project = { id: "prj_1", name: "demo", repo: null, path: "/work/demo", added_at: "", removed_at: null };

const routerFor = (component: object) => createRouter({ history: createMemoryHistory(), routes: [{ path: "/", name: "home", component }, { path: "/runs/:runRef", name: "run", component: { template: "<div/>" } }, { path: "/sign-in", component }, { path: "/welcome", name: "welcome", component: { template: "<div>welcome</div>" } }] });

beforeEach(() => {
  for (const fn of Object.values(Api)) fn.mockReset();
  Api.flows.mockResolvedValue([]);
  Api.workspaces.mockResolvedValue([]);
  sessionStorage.clear();
  localStorage.clear();
  stopLive();
  session.signedIn = false;
});

describe("SignInView", () => {
  it("keeps the token and signs in when the daemon accepts it", async () => {
    Api.check.mockResolvedValue({ role: "owner" });
    Api.approvals.mockResolvedValue([]);
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {}))); // the event stream, never answering
    const router = routerFor(SignInView);
    await router.push("/sign-in");
    const wrapper = mount(SignInView, { global: { plugins: [router] } });
    await wrapper.find("input").setValue("  good-token  ");
    await wrapper.find("form").trigger("submit");
    await flushPromises();
    expect(Api.check).toHaveBeenCalledWith("good-token");
    expect(tokenStore.get()).toBe("good-token");
    expect(session.signedIn).toBe(true);
    expect(router.currentRoute.value.path).toBe("/");
    stopLive();
    vi.unstubAllGlobals();
  });

  it("says the token is wrong, and stores nothing", async () => {
    Api.check.mockRejectedValue(new ApiError(401, "unauthorized", "missing or invalid token"));
    const router = routerFor(SignInView);
    await router.push("/sign-in");
    const wrapper = mount(SignInView, { global: { plugins: [router] } });
    await wrapper.find("input").setValue("typo");
    await wrapper.find("form").trigger("submit");
    await flushPromises();
    expect(wrapper.find('[role="alert"]').text()).toContain("not the daemon's");
    expect(tokenStore.get()).toBeNull();
    expect(session.signedIn).toBe(false);
  });

  it("never follows a next= that leaves the app", async () => {
    Api.check.mockResolvedValue({ role: "owner" });
    Api.approvals.mockResolvedValue([]);
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    const router = routerFor(SignInView);
    await router.push("/sign-in?next=//evil.example.com");
    const wrapper = mount(SignInView, { global: { plugins: [router] } });
    await wrapper.find("input").setValue("tok");
    await wrapper.find("form").trigger("submit");
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/");
    stopLive();
    vi.unstubAllGlobals();
  });
});

describe("pairing a phone", () => {
  const device = { id: "dev_1", name: "Pixel 9", paired_at: "2026-12-08T10:00:00Z", revoked_at: null };

  it("trades the code for a device token, signs in with it, and leaves the code out of the address", async () => {
    Api.pair.mockResolvedValue({ device_id: "dev_1", token: `mdt_${"a".repeat(64)}` });
    Api.check.mockResolvedValue({ role: "device", device });
    Api.approvals.mockResolvedValue([]);
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    const router = routerFor(SignInView);
    await router.push("/sign-in?code=ABCD-EFGH");
    const wrapper = mount(SignInView, { global: { plugins: [router] } });
    expect((wrapper.find("#code").element as HTMLInputElement).value).toBe("ABCD-EFGH"); // from the link the computer showed
    await wrapper.find("#device-name").setValue("Pixel 9");
    await wrapper.find("form").trigger("submit");
    await flushPromises();
    expect(Api.pair).toHaveBeenCalledWith("ABCD-EFGH", "Pixel 9");
    expect(Api.check).toHaveBeenCalledWith(`mdt_${"a".repeat(64)}`);
    expect(tokenStore.get()).toBe(`mdt_${"a".repeat(64)}`);
    expect(session).toMatchObject({ signedIn: true, role: "device", deviceId: "dev_1" });
    expect(router.currentRoute.value.fullPath).toBe("/"); // no ?code= left behind
    stopLive();
    vi.unstubAllGlobals();
  });

  it("says when the code is wrong, and stores nothing", async () => {
    Api.pair.mockRejectedValue(new ApiError(401, "invalid_code", "that code is wrong or has expired"));
    const router = routerFor(SignInView);
    await router.push("/sign-in?code=NOPE-NOPE");
    const wrapper = mount(SignInView, { global: { plugins: [router] } });
    await wrapper.find("form").trigger("submit");
    await flushPromises();
    expect(wrapper.find('[role="alert"]').text()).toContain("wrong or has expired");
    expect(tokenStore.get()).toBeNull();
  });

  it("signing out on a phone tells the daemon, so the token dies; offline it still signs out", async () => {
    tokenStore.set("mdt_x");
    Object.assign(session, { signedIn: true, role: "device", deviceId: "dev_1" });
    Api.revokeDevice.mockRejectedValueOnce(new ApiError(0, "network", "cannot reach the daemon"));
    await signOut();
    expect(Api.revokeDevice).toHaveBeenCalledWith("dev_1");
    expect(tokenStore.get()).toBeNull();
    expect(session).toMatchObject({ signedIn: false, role: null });
  });

  it("lets the owner make a code and revoke a phone, but shows a phone only its own entry", async () => {
    Api.devices.mockResolvedValue([device]);
    Api.startPairing.mockResolvedValue({ code: "ABCD-EFGH", expires_at: "2099-01-01T10:05:00Z" });
    Api.revokeDevice.mockResolvedValue({ revoked: true });
    (window as unknown as { confirm: unknown }).confirm = vi.fn(() => true);
    Object.assign(session, { signedIn: true, role: "owner", deviceId: null });
    const owner = mount(DevicesView);
    await flushPromises();
    expect(owner.text()).toContain("Pixel 9");
    await owner.findAll("button").find((b) => b.text() === "Make a pairing code")!.trigger("click");
    await flushPromises();
    expect(owner.find('[aria-label="Pairing code"]').text()).toBe("ABCD-EFGH");
    expect(owner.find("svg.qr").exists()).toBe(false); // no public address and this page is not reachable by a phone: no QR, and it says how to get one
    expect(owner.text()).toContain("Getting started");
    expect(owner.text()).not.toContain("MANTA_PUBLIC_URL");
    await owner.findAll("button").find((b) => b.text() === "Sign out")!.trigger("click");
    await flushPromises();
    expect(Api.revokeDevice).toHaveBeenCalledWith("dev_1");

    Api.startPairing.mockResolvedValue({ code: "ABCD-EFGH", expires_at: "2099-01-01T10:05:00Z", link: "https://arkhe.tail1234.ts.net/sign-in?code=ABCD-EFGH" });
    await owner.findAll("button").find((b) => b.text() === "Make another")!.trigger("click");
    await flushPromises();
    expect(owner.find("svg.qr").exists()).toBe(true); // the daemon gave its public address: a QR code of the link
    expect(owner.find("svg.qr").attributes("aria-label")).toContain("QR code");
    expect(owner.find("svg.qr path").attributes("d")).toMatch(/^M\d+ \d+h1v1h-1z/);
    expect(owner.html()).not.toContain("v-html");
    expect(owner.find('a[href="https://arkhe.tail1234.ts.net/sign-in?code=ABCD-EFGH"]').exists()).toBe(true);

    Api.grantDevice.mockResolvedValue({ ...device, terminal: true });
    await owner.findAll("button").find((b) => b.text() === "Allow terminal")!.trigger("click");
    await flushPromises();
    expect(Api.grantDevice).toHaveBeenCalledWith("dev_1", { terminal: true });

    Object.assign(session, { role: "device", deviceId: "dev_1" });
    const phone = mount(DevicesView);
    await flushPromises();
    expect(phone.findAll("button").some((b) => /terminal/i.test(b.text()))).toBe(false);
    expect(phone.text()).toContain("(this phone)");
    expect(phone.text()).not.toContain("Make a pairing code");
    expect(phone.findAll("button").some((b) => b.text() === "Sign out")).toBe(false);
  });
});

describe("RunView", () => {
  const detail = (over: Partial<RunDetail> = {}): RunDetail => ({ run: run(), workspace: null, tasks: [task()], approvals: [], ...over });

  it("draws the run's Flow as a graph, and still works when the Flow cannot be fetched", async () => {
    const flow = { metadata: { name: "task" }, params: {}, nodes: [{ id: "implement", type: "agent", profile: "implementer" }], edges: ["implement"] };
    Api.run.mockResolvedValue(detail());
    Api.runEvents.mockResolvedValue([]);
    Api.flow.mockResolvedValue(flow);
    const drawn = mount(RunView, { props: { runRef: "calm-manta" } });
    await flushPromises();
    expect(Api.flow).toHaveBeenCalledWith("task");
    expect(drawn.find("svg.graph-svg").exists()).toBe(true);
    Api.flow.mockRejectedValue(new ApiError(404, "unknown_flow", "no flow named task"));
    const plain = mount(RunView, { props: { runRef: "other-run" } });
    await flushPromises();
    expect(plain.find("svg.graph-svg").exists()).toBe(false);
    expect(plain.text()).toContain("calm-manta"); // the rest of the page is there
  });

  it("shows the steps, the failures of a verification, and the changed files", async () => {
    Api.run.mockResolvedValue(
      detail({
        run: run({ status: "verifying" }),
        tasks: [
          task(),
          task({ id: "t2", node_id: "verify", type: "action", profile: "action", uses: "verification.run", status: "succeeded", summary: "1 blocking failure(s)", outputs: { passed: false, blocking_failures: ["test: `npm test` exited with 1: 2 failed"] } }),
          task({ id: "t3", iteration: 2, status: "running", summary: null, last_activity: "Edit src/cli.ts" }),
        ],
      }),
    );
    Api.runEvents.mockResolvedValue([]);
    const wrapper = mount(RunView, { props: { runRef: "calm-manta" } });
    await flushPromises();
    const text = wrapper.text();
    expect(text).toContain("calm-manta");
    expect(text).toContain("Verifying");
    expect(text).toContain("Round 1");
    expect(text).toContain("Round 2");
    expect(text).toContain("Checks failed");
    expect(text).toContain("npm test");
    expect(text).toContain("1 changed file");
    expect(text).toContain("Edit src/cli.ts");
    expect(wrapper.find('[aria-label="Blocking failures"]').exists()).toBe(true);
  });

  it("asks for approval, and sends the decision", async () => {
    Api.run.mockResolvedValue(detail({ run: run({ status: "awaiting_approval" }), approvals: [approval()] }));
    Api.runEvents.mockResolvedValue([]);
    Api.decide.mockResolvedValue({ ...approval(), status: "approved" });
    const wrapper = mount(RunView, { props: { runRef: "calm-manta" } });
    await flushPromises();
    expect(wrapper.text()).toContain("Needs your approval");
    expect(wrapper.text()).toContain("Run verification.run in the workspace");
    await wrapper.findAll("button").find((b) => b.text() === "Approve")!.trigger("click");
    await flushPromises();
    expect(Api.decide).toHaveBeenCalledWith("apr_1", "approved");
  });

  it("hides the stop button on a finished run, and confirms before stopping a live one", async () => {
    Api.runEvents.mockResolvedValue([]);
    Api.run.mockResolvedValue(detail({ run: run({ status: "done" }) }));
    const done = mount(RunView, { props: { runRef: "calm-manta" } });
    await flushPromises();
    expect(done.text()).not.toContain("Stop run");

    Api.run.mockResolvedValue(detail());
    Api.cancel.mockResolvedValue(run({ status: "cancelled" }));
    const live = mount(RunView, { props: { runRef: "calm-manta" } });
    await flushPromises();
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    vi.stubGlobal("confirm", confirm);
    (window as unknown as { confirm: unknown }).confirm = confirm;
    const stop = live.findAll("button").find((b) => b.text() === "Stop run")!;
    await stop.trigger("click");
    expect(Api.cancel).not.toHaveBeenCalled();
    await stop.trigger("click");
    await flushPromises();
    expect(Api.cancel).toHaveBeenCalledWith("calm-manta");
    expect(confirm).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
  });

  it("offers a take-over on a live run and a hand-back on a paused one", async () => {
    Api.runEvents.mockResolvedValue([]);
    Api.run.mockResolvedValue(detail());
    Api.pause.mockResolvedValue(run({ status: "paused" }));
    const live = mount(RunView, { props: { runRef: "calm-manta" } });
    await flushPromises();
    expect(live.findAll("button").some((b) => b.text() === "Hand back to the agent")).toBe(false);
    const confirm = vi.fn().mockReturnValue(true);
    (window as unknown as { confirm: unknown }).confirm = confirm;
    await live.findAll("button").find((b) => b.text() === "Take over")!.trigger("click");
    await flushPromises();
    expect(Api.pause).toHaveBeenCalledWith("calm-manta");

    Api.run.mockResolvedValue(detail({ run: run({ status: "paused" }) }));
    Api.resume.mockResolvedValue(run({ status: "executing" }));
    const paused = mount(RunView, { props: { runRef: "calm-manta" } });
    await flushPromises();
    expect(paused.findAll("button").some((b) => b.text() === "Take over")).toBe(false);
    await paused.findAll("button").find((b) => b.text() === "Hand back to the agent")!.trigger("click");
    await flushPromises();
    expect(Api.resume).toHaveBeenCalledWith("calm-manta");
  });

  it("says when the run cannot be loaded", async () => {
    Api.run.mockRejectedValue(new ApiError(404, "unknown_run", "no run nope"));
    const wrapper = mount(RunView, { props: { runRef: "nope" } });
    await flushPromises();
    expect(wrapper.find('[role="alert"]').text()).toBe("no run nope");
  });
});

describe("a human step in a run", () => {
  const detail = (over: Partial<RunDetail> = {}): RunDetail => ({ run: run(), workspace: null, tasks: [task()], approvals: [], ...over });
  const humanRun = () => {
    Api.runEvents.mockResolvedValue([]);
    Api.flow.mockResolvedValue({ apiVersion: "manta/v1", kind: "Flow", metadata: { name: "review", description: "" }, params: {}, nodes: [{ id: "implement", type: "agent", profile: "implementer" }, { id: "look", type: "human", instructions: "Read it and fix what you dislike." }], edges: ["implement -> look"] });
    Api.run.mockResolvedValue(detail({ run: run({ status: "paused", flow_name: "review" }), tasks: [task(), task({ id: "t2", node_id: "look", type: "human", profile: "human", status: "paused", outputs: null })] }));
  };
  it("shows what the owner is asked to do and hands back with a note, in the flow's own words", async () => {
    humanRun();
    Api.resume.mockResolvedValue(run({ status: "executing" }));
    const w = mount(RunView, { props: { runRef: "calm-manta" } });
    await flushPromises();
    expect(w.text()).toContain("Read it and fix what you dislike.");
    expect(w.findAll("button").some((b) => b.text() === "Hand back to the agent")).toBe(false);
    await w.find("#hand-note").setValue("looked, fixed one thing");
    await w.findAll("button").find((b) => b.text() === "Done, continue the flow")!.trigger("click");
    await flushPromises();
    expect(Api.resume).toHaveBeenCalledWith("calm-manta", "looked, fixed one thing");
  });
});

describe("choosing a flow on Home", () => {
  it("offers the flows when there is more than one, and starts the chosen one; the plain task flow sends no name", async () => {
    Api.projects.mockResolvedValue([project]);
    Api.runs.mockResolvedValue([]);
    Api.flows.mockResolvedValue([{ name: "task", description: "t", human_steps: 0 }, { name: "chat", description: "c", human_steps: 0 }, { name: "review", description: "r", human_steps: 1 }]);
    Api.startRun.mockResolvedValue(run());
    const router = routerFor(HomeView);
    await router.push("/");
    const w = mount(HomeView, { global: { plugins: [router] } });
    await flushPromises();
    const options = w.findAll("#flow option").map((o) => o.text());
    expect(options).toEqual(["task", "review (you review)"]); // chat turns are not started from here
    await w.find("#prompt").setValue("do it");
    await w.findAll("button").find((b) => b.text() === "Start run")!.trigger("click");
    await flushPromises();
    expect(Api.startRun.mock.calls[0]![0]).not.toHaveProperty("flow");
    await w.find("#flow").setValue("review");
    await w.findAll("button").find((b) => b.text() === "Start run")!.trigger("click");
    await flushPromises();
    expect(Api.startRun.mock.calls[1]![0]).toMatchObject({ flow: "review" });
  });
});

describe("pictures on Home", () => {
  it("uploads a chosen picture, shows it, sends its id with the run, and a refusal is shown", async () => {
    Api.projects.mockResolvedValue([project]);
    Api.runs.mockResolvedValue([]);
    Api.flows.mockResolvedValue([]);
    Api.startRun.mockResolvedValue(run());
    Object.defineProperty(URL, "createObjectURL", { value: () => "blob:x", configurable: true });
    Object.defineProperty(URL, "revokeObjectURL", { value: () => {}, configurable: true });
    const router = routerFor(HomeView);
    await router.push("/");
    const w = mount(HomeView, { global: { plugins: [router] } });
    await flushPromises();
    const choose = async (name: string) => {
      const input = w.find('input[type="file"]');
      Object.defineProperty(input.element, "files", { value: [new File([new Uint8Array(8)], name, { type: "image/gif" })], configurable: true });
      await input.trigger("change");
      await flushPromises();
    };
    Api.attachPicture.mockRejectedValueOnce(new Error("only PNG, JPEG, GIF and WebP pictures can be attached"));
    await choose("bad.gif");
    expect(w.find('[role="alert"]').text()).toContain("only PNG");
    Api.attachPicture.mockResolvedValueOnce({ id: "att_1", type: "gif", size: 8 });
    await choose("ok.gif");
    expect(w.findAll(".pic-list li")).toHaveLength(1);
    await w.find("#prompt").setValue("like this");
    expect(w.findAll("button").find((b) => b.text() === "Ask the agent")!.attributes("disabled")).toBeDefined(); // a chat turn carries no pictures
    await w.findAll("button").find((b) => b.text() === "Start run")!.trigger("click");
    await flushPromises();
    expect(Api.startRun.mock.calls[0]![0]).toMatchObject({ prompt: "like this", attachments: ["att_1"] });
  });
});

describe("HomeView", () => {
  it("starts a run for the chosen project and goes to it", async () => {
    Api.projects.mockResolvedValue([project]);
    Api.runs.mockResolvedValue([run()]);
    Api.startRun.mockResolvedValue(run({ name: "quiet-ray" }));
    const router = routerFor(HomeView);
    await router.push("/");
    const wrapper = mount(HomeView, { global: { plugins: [router] } });
    await flushPromises();
    expect(wrapper.text()).toContain("calm-manta");
    const start = wrapper.findAll("button").find((b) => b.text() === "Start run")!;
    expect(start.attributes("disabled")).toBeDefined(); // no prompt yet
    await wrapper.find("textarea").setValue("fix the bug");
    await wrapper.find("#budget").setValue("2.5");
    await start.trigger("click");
    await flushPromises();
    expect(Api.startRun).toHaveBeenCalledWith({ project_id: "prj_1", prompt: "fix the bug", budget: 2.5 });
    expect(router.currentRoute.value.path).toBe("/runs/quiet-ray");
  });

  it("lists the sessions: workspaces with only chat turns or nothing yet, not those that have a run", async () => {
    Api.projects.mockResolvedValue([project]);
    Api.runs.mockResolvedValue([run({ id: "run_a", workspace_id: "ws_run" }), run({ id: "run_c", name: "c1", flow_name: "chat", workspace_id: "ws_chat", updated_at: "2026-12-15T10:00:00Z" })]);
    const ws = (id: string, name: string) => ({ id, project_id: "prj_1", name, kind: "worktree", path: "/x", branch: "b", base_commit: "c", holder: "agent", created_at: "2026-12-15T09:00:00Z", deleted_at: null });
    Api.workspaces.mockResolvedValue([ws("ws_run", "has-run"), ws("ws_chat", "talked-to"), ws("ws_new", "brand-new")]);
    const router = routerFor(HomeView);
    router.addRoute({ name: "project", path: "/workspaces/:workspaceId", component: { template: "<div/>" } });
    await router.push("/");
    const wrapper = mount(HomeView, { global: { plugins: [router] } });
    await flushPromises();
    const rows = wrapper.findAll("[aria-label='Sessions'] .row-title").map((r) => r.text());
    expect(rows).toEqual(["talked-to", "brand-new"]);
    expect(wrapper.find("[aria-label='Sessions']").text()).toContain("1 message");
  });

  it("asks the agent: opens a session with no run, sends the message as its first turn and goes to the project", async () => {
    Api.projects.mockResolvedValue([project]);
    Api.runs.mockResolvedValue([]);
    Api.startSession.mockResolvedValue({ id: "ws_9", project_id: "prj_1", name: "calm-whelk" });
    Api.sendChat.mockResolvedValue(run());
    const router = routerFor(HomeView);
    router.addRoute({ name: "project", path: "/workspaces/:workspaceId", component: { template: "<div/>" } });
    await router.push("/");
    const wrapper = mount(HomeView, { global: { plugins: [router] } });
    await flushPromises();
    await wrapper.find("textarea").setValue("give me a summary of the project");
    await wrapper.find("form").trigger("submit");
    await flushPromises();
    expect(Api.startSession).toHaveBeenCalledWith("prj_1");
    expect(Api.sendChat).toHaveBeenCalledWith("ws_9", "give me a summary of the project");
    expect(Api.startRun).not.toHaveBeenCalled();
    expect(router.currentRoute.value.path).toBe("/workspaces/ws_9");
  });

  it("creates a project from scratch in the default folder, and only names another folder when it was changed", async () => {
    Api.projects.mockResolvedValue([project]);
    Api.runs.mockResolvedValue([]);
    session.role = "owner";
    Api.projectsFolder.mockResolvedValue({ dir: "/home/me/projects" });
    Api.createProject.mockResolvedValue({ ...project, id: "prj_2", name: "my-app" });
    const router = routerFor(HomeView);
    await router.push("/");
    const wrapper = mount(HomeView, { global: { plugins: [router] } });
    await flushPromises();
    expect(wrapper.text()).toContain("/home/me/projects");
    await wrapper.find("#new-name").setValue("my-app");
    await wrapper.find("form[aria-label='New project']").trigger("submit");
    await flushPromises();
    expect(Api.createProject).toHaveBeenLastCalledWith("my-app", undefined);
    await wrapper.findAll("button").find((b) => b.text() === "Change folder")!.trigger("click");
    await wrapper.find("input[aria-label='Folder for new projects']").setValue("/home/me/other");
    await wrapper.find("#new-name").setValue("second");
    await wrapper.find("form[aria-label='New project']").trigger("submit");
    await flushPromises();
    expect(Api.createProject).toHaveBeenLastCalledWith("second", "/home/me/other");
  });

  it("keeps chat turns out of the runs list", async () => {
    Api.projects.mockResolvedValue([project]);
    Api.runs.mockResolvedValue([run(), run({ id: "run_2", name: "chatty-fin", flow_name: "chat" })]);
    const router = routerFor(HomeView);
    await router.push("/");
    const wrapper = mount(HomeView, { global: { plugins: [router] } });
    await flushPromises();
    expect(wrapper.text()).toContain("calm-manta");
    expect(wrapper.text()).not.toContain("chatty-fin");
  });

  it("asks for a project first when there is none, and rejects a bad budget", async () => {
    Api.projects.mockResolvedValue([]);
    Api.runs.mockResolvedValue([]);
    session.role = "owner";
    localStorage.clear();
    const router = routerFor(HomeView);
    await router.push("/");
    const first = mount(HomeView, { global: { plugins: [router] } });
    await flushPromises();
    await new Promise((r) => setTimeout(r, 20));
    expect(router.currentRoute.value.name).toBe("welcome"); // first time, nothing set up: taken to Getting started
    first.unmount();
    localStorage.setItem("manta.welcome.done", "1");
    await router.push("/");
    const empty = mount(HomeView, { global: { plugins: [router] } });
    await flushPromises();
    expect(router.currentRoute.value.name).toBe("home"); // closed once: not sent again
    expect(empty.text()).toContain("Getting started");
    expect(empty.text()).not.toContain("mantad");

    Api.projects.mockResolvedValue([project]);
    const wrapper = mount(HomeView, { global: { plugins: [router] } });
    await flushPromises();
    await wrapper.find("textarea").setValue("x");
    await wrapper.find("#budget").setValue("lots");
    await wrapper.findAll("button").find((b) => b.text() === "Start run")!.trigger("click");
    await flushPromises();
    expect(Api.startRun).not.toHaveBeenCalled();
    expect(wrapper.find('[role="alert"]').text()).toContain("budget must be a number");
  });
});
