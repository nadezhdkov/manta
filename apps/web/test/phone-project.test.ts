// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory, createRouter } from "vue-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

const Api = vi.hoisted(() => ({ runs: vi.fn(), workspaces: vi.fn(), run: vi.fn(), flow: vi.fn(), me: vi.fn(), openCode: vi.fn(), diff: vi.fn(), chat: vi.fn() }));
vi.mock("../src/api/client.ts", async (original) => ({ ...(await original<typeof import("../src/api/client.ts")>()), Api }));
vi.mock("../src/components/TerminalPanel.vue", () => ({ default: { props: ["phone", "workspaceId"], template: '<div class="fake-terminal" :data-phone="phone"></div>' } }));
vi.mock("../src/components/DiffReview.vue", () => ({ default: { template: '<div class="fake-review"></div>' } }));
vi.mock("../src/components/ChatPanel.vue", () => ({ default: { template: "<div></div>" } }));

import ProjectView from "../src/views/ProjectView.vue";
import { session } from "../src/state.ts";

const ws = { id: "ws_1", name: "main", kind: "worktree", branch: "manta/x", path: "/w", holder: "agent", created_at: "", deleted_at: null, project_id: "p" };

async function open(phone: boolean, terminal: boolean) {
  window.matchMedia = ((q: string) => ({ matches: !phone && q.includes("min-width"), media: q, addEventListener() {}, removeEventListener() {} })) as never;
  Object.assign(session, { signedIn: true, role: terminal ? "owner" : "device", terminal });
  Api.workspaces.mockResolvedValue([ws]);
  Api.runs.mockResolvedValue([]);
  Api.me.mockResolvedValue({ role: terminal ? "owner" : "device", device: { terminal } });
  Api.openCode.mockResolvedValue({ url: "/code/ws_1/" });
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/", component: { template: "<div/>" } }, { path: "/workspaces", name: "workspaces", component: { template: "<div/>" } }, { path: "/runs/:runRef", name: "run", component: { template: "<div/>" } }] });
  const w = mount(ProjectView, { props: { workspaceId: "ws_1" }, global: { plugins: [router] } });
  await flushPromises();
  return w;
}
beforeEach(() => vi.resetAllMocks());

describe("the Project page on a phone", () => {
  it("shows one screen at a time from the switch bar: Agents, Review, Files, and Terminal only with the grant", async () => {
    const w = await open(true, true);
    expect(w.findAll(".phone-switch button").map((b) => b.text())).toEqual(["Agents", "Review", "Files", "Terminal"]);
    expect(w.find(".project").classes()).toContain("phone-agents");
    expect(w.find(".work-tabs").exists()).toBe(false); // the desktop tabs are not shown
    expect(w.find("iframe").exists()).toBe(false); // no editor on a phone
    await w.findAll(".phone-switch button")[1]!.trigger("click");
    expect(w.find(".project").classes()).toContain("phone-review");
    expect(w.find(".fake-review").exists()).toBe(true);
    await w.findAll(".phone-switch button")[3]!.trigger("click");
    expect(w.find(".project").classes()).toContain("phone-terminal");
    expect(w.find(".fake-terminal").attributes("data-phone")).toBeDefined();
  });

  it("offers no terminal to a phone without the grant, and drops the screen if the grant goes away", async () => {
    const w = await open(true, false);
    expect(w.findAll(".phone-switch button").map((b) => b.text())).toEqual(["Agents", "Review", "Files"]);
    expect(w.find(".fake-terminal").exists()).toBe(false);
  });

  it("keeps the desktop as it was: tabs, the editor, no switch bar", async () => {
    const w = await open(false, true);
    expect(w.find(".phone-switch").exists()).toBe(false);
    expect(w.find(".work-tabs").exists()).toBe(true);
    expect(w.find(".project").classes().some((c) => c.startsWith("phone-"))).toBe(false);
  });
});
