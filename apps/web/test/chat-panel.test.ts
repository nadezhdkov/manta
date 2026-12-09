// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatTurn } from "../src/api/types.ts";

const Api = vi.hoisted(() => ({ chat: vi.fn(), sendChat: vi.fn() }));
vi.mock("../src/api/client.ts", async (original) => ({ ...(await original<typeof import("../src/api/client.ts")>()), Api }));

import ChatPanel from "../src/components/ChatPanel.vue";

const turn = (over: Partial<ChatTurn> = {}): ChatTurn => ({ run_id: "run_1", run: "calm-manta", status: "done", message: "what changed?", reply: "Only ok.txt.", error: null, cost: 0.01, created_at: "2026-12-09T10:00:00Z", progress: [], ...over });

beforeEach(() => vi.resetAllMocks());

describe("ChatPanel", () => {
  it("shows the conversation and sends a message", async () => {
    Api.chat.mockResolvedValueOnce([turn()]).mockResolvedValue([turn(), turn({ run_id: "run_2", status: "executing", message: "and the tests?", reply: null })]);
    Api.sendChat.mockResolvedValue({});
    const wrapper = mount(ChatPanel, { props: { workspaceId: "ws_1" } });
    await flushPromises();
    expect(wrapper.text()).toContain("what changed?");
    expect(wrapper.text()).toContain("Only ok.txt.");

    await wrapper.find("textarea").setValue("and the tests?");
    await wrapper.find("form").trigger("submit");
    await flushPromises();
    expect(Api.sendChat).toHaveBeenCalledWith("ws_1", "and the tests?");
    expect(wrapper.text()).toContain("Working…");
    expect(wrapper.text()).not.toContain("Read:");
    expect((wrapper.find("button[type=submit]").element as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows what the agent has done so far in a turn that is still working", async () => {
    Api.chat.mockResolvedValue([turn({ status: "executing", reply: null, progress: [{ message: "src/a.ts", tool: "Read" }, { message: "Looking at the parser." }] })]);
    const wrapper = mount(ChatPanel, { props: { workspaceId: "ws_1" } });
    await flushPromises();
    expect(wrapper.text()).toContain("Read: src/a.ts");
    expect(wrapper.text()).toContain("Looking at the parser.");
    expect(wrapper.text()).toContain("Working…");
  });

  it("says why a turn has no answer and shows a refused message", async () => {
    Api.chat.mockResolvedValue([turn({ status: "failed", reply: null, error: "budget" })]);
    Api.sendChat.mockRejectedValue(new Error("run x is still working in this workspace"));
    const wrapper = mount(ChatPanel, { props: { workspaceId: "ws_1" } });
    await flushPromises();
    expect(wrapper.text()).toContain("budget");
    await wrapper.find("textarea").setValue("hi");
    await wrapper.find("form").trigger("submit");
    await flushPromises();
    expect(wrapper.find('[role="alert"]').text()).toContain("still working");
  });
});
