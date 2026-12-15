// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory, createRouter } from "vue-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectInfo } from "../src/api/types.ts";

const Api = vi.hoisted(() => ({ projects: vi.fn(), repoSuggestions: vi.fn(), agentHealth: vi.fn(), connectInfo: vi.fn(), dirs: vi.fn(), addProject: vi.fn(), startPairing: vi.fn() }));
vi.mock("../src/api/client.ts", async (original) => ({ ...(await original<typeof import("../src/api/client.ts")>()), Api }));

import { ApiError } from "../src/api/client.ts";
import { agentRows, dismissWelcome, phoneSteps, welcomeDismissed } from "../src/lib/welcome.ts";
import { session } from "../src/state.ts";
import WelcomeView from "../src/views/WelcomeView.vue";

const page = { template: "<div/>" };
const mountIt = async () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/", name: "home", component: page }, { path: "/welcome", name: "welcome", component: WelcomeView }] });
  await router.push("/welcome");
  const w = mount(WelcomeView, { global: { plugins: [router] } });
  await flushPromises();
  return { w, router };
};
const connect = (over: Partial<ConnectInfo> = {}): ConnectInfo => ({ tailscale: "missing", name: null, publicUrl: null, port: 7777, restart: false, ...over });

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  Object.assign(session, { signedIn: true, role: "owner", deviceId: null });
  Api.projects.mockResolvedValue([]);
  Api.repoSuggestions.mockResolvedValue([{ name: "api", path: "/home/me/code/api" }]);
  Api.agentHealth.mockResolvedValue([{ id: "claude-code", ok: true, detail: "2.1.0" }, { id: "codex", ok: false, detail: "spawn codex ENOENT" }]);
  Api.connectInfo.mockResolvedValue(connect());
});

describe("what the Welcome screen tells people to do", () => {
  it("names the agents and gives an install command only for the missing ones", () => {
    const rows = agentRows([{ id: "claude-code", ok: true, detail: "x" }, { id: "codex", ok: false, detail: "y" }, { id: "other", ok: false, detail: "z" }]);
    expect(rows.map((r) => [r.name, r.ok])).toEqual([["Claude Code", true], ["Codex", false], ["other", false]]);
    expect(rows[1]!.install).toContain("@openai/codex");
    expect(rows[2]!.install).toBe("");
  });
  it("lists the phone steps from what was found, and none when the link is ready", () => {
    expect(phoneSteps({ tailscale: "missing", port: 8080 }).map((s) => s.command)).toEqual([undefined, "tailscale up", "tailscale serve --bg http://127.0.0.1:8080"]);
    expect(phoneSteps({ tailscale: "stopped", port: 7777 }).map((s) => s.command)).toEqual(["tailscale up", "tailscale serve --bg http://127.0.0.1:7777"]);
    expect(phoneSteps({ tailscale: "no_serve", port: 7777 }).map((s) => s.command)).toEqual(["tailscale serve --bg http://127.0.0.1:7777"]);
    expect(phoneSteps({ tailscale: "ready", port: 7777 })).toEqual([]);
  });
  it("remembers that it was closed", () => {
    expect(welcomeDismissed()).toBe(false);
    dismissWelcome();
    expect(welcomeDismissed()).toBe(true);
  });
});

describe("WelcomeView", () => {
  it("offers repositories found on the computer and adds a ticked one", async () => {
    Api.addProject.mockResolvedValue({ id: "prj_1", name: "api", path: "/home/me/code/api" });
    const { w } = await mountIt();
    expect(w.text()).toContain("Found on this computer");
    expect(w.findAll("button").find((b) => b.text() === "Add 0 projects")!.attributes("disabled")).toBeDefined();
    await w.find(".check-row input").trigger("change");
    await w.findAll("button").find((b) => b.text() === "Add 1 project")!.trigger("click");
    await flushPromises();
    expect(Api.addProject).toHaveBeenCalledWith("/home/me/code/api");
    expect(w.text()).toContain("Added “api”");
  });

  it("picks a folder by browsing, and says in plain words when it is not a git project", async () => {
    Api.dirs.mockResolvedValueOnce({ path: "/home/me", parent: null, entries: [{ name: "code", path: "/home/me/code", repo: false }, { name: "app", path: "/home/me/app", repo: true }], truncated: false });
    Api.addProject.mockRejectedValue(new ApiError(400, "invalid_repo", "/home/me is not inside a git repository"));
    const { w } = await mountIt();
    await w.findAll("button").find((b) => b.text().startsWith("Choose another folder"))!.trigger("click");
    await flushPromises();
    expect(w.find(".picker-path").text()).toBe("/home/me");
    expect(w.text()).toContain("git project");
    expect(w.text()).not.toContain("↑ Up"); // already at the top
    await w.findAll("button").find((b) => b.text() === "Use this folder")!.trigger("click");
    await flushPromises();
    expect(w.find(".error").text()).toContain("not a git project yet");
    expect(w.find(".error").text()).not.toContain("invalid_repo");
  });

  it("shows which agents are ready and the command to copy for one that is missing", async () => {
    const { w } = await mountIt();
    expect(w.find(".agent-status").text()).toContain("Claude Code");
    expect(w.find(".agent-status").text()).toContain("✓ Ready");
    expect(w.find(".agent-status .cmd code").text()).toBe("npm install -g @openai/codex");
  });

  it("walks through Tailscale when it is missing, with a button to check again", async () => {
    const { w } = await mountIt();
    const text = w.find('[aria-label="Use it from your phone"]').text();
    expect(text).toContain("optional");
    expect(text).toContain("tailscale up");
    expect(text).toContain("tailscale serve --bg http://127.0.0.1:7777");
    Api.connectInfo.mockResolvedValue(connect({ tailscale: "no_serve", name: "pc.tail1234.ts.net" }));
    await w.findAll("button").find((b) => b.text() === "Check again")!.trigger("click");
    await flushPromises();
    expect(Api.connectInfo).toHaveBeenLastCalledWith(true);
    expect(w.find('[aria-label="Use it from your phone"]').text()).not.toContain("tailscale up");
  });

  it("shows the QR and the code once the phone link is ready", async () => {
    Api.connectInfo.mockResolvedValue(connect({ tailscale: "ready", name: "pc.tail1234.ts.net", publicUrl: "https://pc.tail1234.ts.net" }));
    Api.startPairing.mockResolvedValue({ code: "ABCD-EFGH", expires_at: new Date(Date.now() + 300000).toISOString(), link: "https://pc.tail1234.ts.net/sign-in?code=ABCD-EFGH" });
    const { w } = await mountIt();
    await w.findAll("button").find((b) => b.text() === "Show a code for my phone")!.trigger("click");
    await flushPromises();
    expect(w.find(".code").text()).toBe("ABCD-EFGH");
    expect(w.find("svg, canvas, img").exists()).toBe(true);
  });

  it("says Skip for now until a project exists, then Done, and closing remembers it", async () => {
    const { w, router } = await mountIt();
    const end = w.find(".welcome-end button");
    expect(end.text()).toBe("Skip for now");
    await end.trigger("click");
    await flushPromises();
    expect(welcomeDismissed()).toBe(true);
    expect(router.currentRoute.value.name).toBe("home");
  });
});

describe("adding many projects at once", () => {
  it("ticks all the folders found and adds them in one go, keeping the ones that failed ticked", async () => {
    Api.repoSuggestions.mockResolvedValue([{ name: "api", path: "/c/api" }, { name: "web", path: "/c/web" }, { name: "old", path: "/d/old" }]);
    Api.addProject.mockImplementation(async (path: string) => {
      if (path === "/d/old") throw new ApiError(400, "invalid_repo", "not a repo");
      return { id: path, name: path.split("/").pop(), path, repo: null, added_at: "", removed_at: null };
    });
    Api.projects.mockResolvedValueOnce([]).mockResolvedValue([{ id: "1", name: "api", path: "/c/api" }, { id: "2", name: "web", path: "/c/web" }]);
    const { w } = await mountIt();
    expect(w.text()).toContain("0 of 3 selected");
    expect(w.findAll(".check-folder").map((b) => b.text())).toEqual([expect.stringContaining("c"), expect.stringContaining("d")]);
    await w.find(".check-all input").trigger("change");
    expect(w.text()).toContain("3 of 3 selected");
    const add = w.findAll("button").find((b) => b.text() === "Add 3 projects")!;
    await add.trigger("click");
    await flushPromises();
    expect(Api.addProject.mock.calls.map((c) => c[0])).toEqual(["/c/api", "/c/web", "/d/old"]);
    expect(w.text()).toContain("Added “2 projects”");
    expect(w.find('[role="alert"]').text()).toContain("old");
    expect(w.findAll(".check-row").map((r) => r.text())).toEqual([expect.stringContaining("old")]);
    expect(w.text()).toContain("1 of 1 selected");
  });
  it("ticks a whole folder from its heading", async () => {
    Api.repoSuggestions.mockResolvedValue([{ name: "api", path: "/c/api" }, { name: "web", path: "/c/web" }, { name: "old", path: "/d/old" }]);
    const { w } = await mountIt();
    await w.findAll(".check-folder")[0]!.trigger("click");
    expect(w.text()).toContain("2 of 3 selected");
    await w.findAll(".check-folder")[0]!.trigger("click");
    expect(w.text()).toContain("0 of 3 selected");
  });
});

describe("Getting started on a paired phone", () => {
  it("lists the repositories found on the computer and adds the ticked ones, without the computer's setup or folder browsing", async () => {
    Object.assign(session, { role: "device", deviceId: "dev_1" });
    Api.addProject.mockResolvedValue({ id: "prj_1", name: "api", path: "/home/me/code/api" });
    const { w } = await mountIt();
    expect(Api.agentHealth).not.toHaveBeenCalled();
    expect(Api.connectInfo).not.toHaveBeenCalled();
    expect(w.text()).toContain("Found on your computer");
    expect(w.text()).not.toContain("Your agents");
    expect(w.findAll("button").some((b) => b.text().startsWith("Choose another folder"))).toBe(false);
    await w.find(".check-row input").trigger("change");
    await w.findAll("button").find((b) => b.text() === "Add 1 project")!.trigger("click");
    await flushPromises();
    expect(Api.addProject).toHaveBeenCalledWith("/home/me/code/api");
  });
});
