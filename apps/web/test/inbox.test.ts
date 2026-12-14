// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory, createRouter } from "vue-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

const Api = vi.hoisted(() => ({ projects: vi.fn(), inbox: vi.fn(), runFromIssue: vi.fn() }));
vi.mock("../src/api/client.ts", async (original) => ({ ...(await original<typeof import("../src/api/client.ts")>()), Api }));
import InboxView from "../src/views/InboxView.vue";

const project = { id: "prj_1", name: "demo", repo: null, path: "/p", added_at: "x", removed_at: null };
const mountIt = async () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/", component: InboxView }, { path: "/runs/:runRef", name: "run", component: { template: "<div/>" } }] });
  await router.push("/");
  const w = mount(InboxView, { global: { plugins: [router] } });
  await flushPromises();
  return { w, router };
};
beforeEach(() => vi.resetAllMocks());

describe("GitHub Inbox", () => {
  it("lists issues and pull requests, and starts a run from an issue", async () => {
    Api.projects.mockResolvedValue([project]);
    Api.inbox.mockResolvedValue({
      issues: [{ number: 5, title: "Crash on start", url: "https://github.com/o/r/issues/5", labels: ["bug"], author: "ana", updated_at: "2026-12-14T10:00:00Z" }],
      prs: [{ number: 9, title: "Fix it", url: "https://github.com/o/r/pull/9", draft: true, author: "bob", updated_at: "2026-12-14T11:00:00Z", review: "" }],
    });
    Api.runFromIssue.mockResolvedValue({ name: "calm-manta" });
    const { w, router } = await mountIt();
    expect(w.text()).toContain("Crash on start");
    expect(w.text()).toContain("#5 · ana");
    await w.findAll("[role=tab]")[1]!.trigger("click");
    expect(w.text()).toContain("Fix it");
    expect(w.text()).toContain("draft");
    expect(w.findAll("button").some((b) => b.text() === "Start a run")).toBe(false); // pull requests are read-only here
    await w.findAll("[role=tab]")[0]!.trigger("click");
    await w.findAll("button").find((b) => b.text() === "Start a run")!.trigger("click");
    await flushPromises();
    expect(Api.runFromIssue).toHaveBeenCalledWith("prj_1", 5);
    expect(router.currentRoute.value.path).toBe("/runs/calm-manta");
  });

  it("shows why GitHub could not be read", async () => {
    Api.projects.mockResolvedValue([project]);
    Api.inbox.mockRejectedValue(new Error("the GitHub CLI (gh) is not installed or not on the daemon's PATH"));
    const { w } = await mountIt();
    expect(w.text()).toContain("not installed");
  });
});
