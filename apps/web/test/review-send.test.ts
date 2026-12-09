// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { saveComments, makeComment } from "../src/lib/review.ts";

const Api = vi.hoisted(() => ({ diff: vi.fn(), sendReview: vi.fn() }));
vi.mock("../src/api/client.ts", () => ({ Api, tokenStore: { get: () => "t" }, ApiError: class extends Error {} }));
vi.mock("../src/state.ts", () => ({ onLiveEvent: () => () => {} }));
import DiffReview from "../src/components/DiffReview.vue";

beforeEach(() => {
  localStorage.clear();
  Api.diff.mockResolvedValue({ base: "abc", files: [{ path: "a.ts", status: "modified", binary: false, additions: 1, deletions: 0, truncated: false, hunks: [{ header: "@@ -1 +1,2 @@", lines: [{ kind: "context", old: 1, new: 1, text: "x" }, { kind: "add", old: null, new: 2, text: "y" }] }] }], omitted: 0 });
  Api.sendReview.mockReset();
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
