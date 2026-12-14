// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { saveComments, makeComment } from "../src/lib/review.ts";

const Api = vi.hoisted(() => ({ diff: vi.fn(), sendReview: vi.fn(), commitSuggestion: vi.fn(), commit: vi.fn(), openPullRequest: vi.fn() }));
vi.mock("../src/api/client.ts", () => ({ Api, tokenStore: { get: () => "t" }, ApiError: class extends Error {} }));
vi.mock("../src/state.ts", () => ({ onLiveEvent: () => () => {} }));
import DiffReview from "../src/components/DiffReview.vue";

beforeEach(() => {
  localStorage.clear();
  Api.diff.mockResolvedValue({ base: "abc", files: [{ path: "a.ts", status: "modified", binary: false, additions: 1, deletions: 0, truncated: false, hunks: [{ header: "@@ -1 +1,2 @@", lines: [{ kind: "context", old: 1, new: 1, text: "x" }, { kind: "add", old: null, new: 2, text: "y" }] }] }], omitted: 0 });
  Api.sendReview.mockReset();
  Api.commit.mockReset();
  Api.commitSuggestion.mockReset();
});

describe("sending review notes", () => {
  it("sends every note with the general message, then clears them and says which run took them", async () => {
    saveComments("ws_1", [makeComment("a.ts", "new", 2, "rename y")]);
    Api.sendReview.mockResolvedValue({ name: "calm-manta" });
    const w = mount(DiffReview, { props: { workspaceId: "ws_1" } });
    await flushPromises();
    await w.find("#review-message").setValue("keep it small");
    await w.find(".review-send").trigger("submit");
    await flushPromises();
    expect(Api.sendReview).toHaveBeenCalledWith("ws_1", [{ file: "a.ts", side: "new", line: 2, text: "rename y" }], "keep it small");
    expect(w.emitted("sent")?.[0]).toEqual(["calm-manta"]);
    expect(localStorage.getItem("manta.review.ws_1")).toBeNull();
    expect(w.find(".review-send").exists()).toBe(false);
  });

  it("keeps the notes and shows the reason when the daemon refuses", async () => {
    saveComments("ws_1", [makeComment("a.ts", "new", 2, "rename y")]);
    Api.sendReview.mockRejectedValue(new Error("run swift-otter is still working in this workspace"));
    const w = mount(DiffReview, { props: { workspaceId: "ws_1" } });
    await flushPromises();
    await w.find(".review-send").trigger("submit");
    await flushPromises();
    expect(w.text()).toContain("still working in this workspace");
    expect(localStorage.getItem("manta.review.ws_1")).not.toBeNull();
    expect(w.emitted("sent")).toBeUndefined();
  });

  it("waits while an agent is working there", async () => {
    saveComments("ws_1", [makeComment("a.ts", "new", 2, "rename y")]);
    const w = mount(DiffReview, { props: { workspaceId: "ws_1", busy: true } });
    await flushPromises();
    expect(w.find(".review-send button.primary").attributes("disabled")).toBeDefined();
    expect(w.text()).toContain("still working here");
  });
});

describe("committing from Review", () => {
  it("offers a suggested message, commits what the person confirmed, and says nothing was pushed", async () => {
    Api.commitSuggestion.mockResolvedValue({ message: "feat: add a flag" });
    Api.commit.mockResolvedValue({ sha: "abcdef1234", branch: "manta/run_1/task", files: 1, message: "feat: add a flag" });
    const w = mount(DiffReview, { props: { workspaceId: "ws_1" } });
    await flushPromises();
    await w.findAll("button").find((b) => b.text() === "Commit…")!.trigger("click");
    await flushPromises();
    expect((w.find("#commit-message").element as HTMLInputElement).value).toBe("feat: add a flag");
    await w.find("#commit-message").setValue("feat: add a --flag");
    await w.find("form[aria-label='Commit']").trigger("submit");
    await flushPromises();
    expect(Api.commit).toHaveBeenCalledWith("ws_1", "feat: add a --flag");
    expect(w.text()).toContain("Committed 1 file on manta/run_1/task (abcdef1). Nothing was pushed.");
    expect(w.find("form[aria-label='Commit']").exists()).toBe(false);
  });

  it("shows why the daemon refused and keeps the form", async () => {
    Api.commitSuggestion.mockResolvedValue({ message: "feat: x" });
    Api.commit.mockRejectedValue(new Error(".env looks like a secret; remove or ignore it first"));
    const w = mount(DiffReview, { props: { workspaceId: "ws_1" } });
    await flushPromises();
    await w.findAll("button").find((b) => b.text() === "Commit…")!.trigger("click");
    await flushPromises();
    await w.find("form[aria-label='Commit']").trigger("submit");
    await flushPromises();
    expect(w.text()).toContain("looks like a secret");
    expect(w.find("form[aria-label='Commit']").exists()).toBe(true);
  });
});

describe("opening a draft pull request after a commit", () => {
  it("offers it only after a commit, titled with the commit message, and shows the address", async () => {
    Api.commitSuggestion.mockResolvedValue({ message: "feat: add a flag" });
    Api.commit.mockResolvedValue({ sha: "abcdef1234", branch: "manta/run_1/task", files: 1, message: "feat: add a flag" });
    Api.openPullRequest.mockResolvedValue({ url: "https://github.com/o/r/pull/7", branch: "manta/run_1/task" });
    const w = mount(DiffReview, { props: { workspaceId: "ws_1" } });
    await flushPromises();
    expect(w.text()).not.toContain("Open a draft pull request");
    await w.findAll("button").find((b) => b.text() === "Commit…")!.trigger("click");
    await flushPromises();
    await w.find("form[aria-label='Commit']").trigger("submit");
    await flushPromises();
    await w.findAll("button").find((b) => b.text().startsWith("Open a draft pull request"))!.trigger("click");
    expect((w.find("#pr-title").element as HTMLInputElement).value).toBe("feat: add a flag");
    await w.find("form[aria-label='Pull request']").trigger("submit");
    await flushPromises();
    expect(Api.openPullRequest).toHaveBeenCalledWith("ws_1", "feat: add a flag");
    expect(w.find("a[href='https://github.com/o/r/pull/7']").exists()).toBe(true);
  });
});
