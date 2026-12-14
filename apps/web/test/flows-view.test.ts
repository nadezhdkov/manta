// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h } from "vue";

const Api = vi.hoisted(() => ({
  flows: vi.fn(),
  studioFlows: vi.fn(),
  studioFlow: vi.fn(),
  flowSource: vi.fn(),
  validateFlow: vi.fn(),
  saveDraft: vi.fn(),
  discardDraft: vi.fn(),
  publishFlow: vi.fn(),
  simulateFlow: vi.fn(),
  editFlow: vi.fn(),
}));
vi.mock("../src/api/client.ts", async (original) => ({ ...(await original<typeof import("../src/api/client.ts")>()), Api }));

import { ApiError } from "../src/api/client.ts";
import { session } from "../src/state.ts";
import FlowsView from "../src/views/FlowsView.vue";

// The editor is its own component with its own tests; here it is a textarea that says what it was given.
const Editor = defineComponent({
  props: { modelValue: String, readonly: Boolean },
  emits: ["update:modelValue"],
  setup: (p, { emit }) => () => h("textarea", { "data-testid": "editor", readonly: p.readonly, value: p.modelValue, onInput: (e: Event) => emit("update:modelValue", (e.target as HTMLTextAreaElement).value) }),
});

const builtin = [{ name: "task", description: "the task flow", human_steps: 0, source: "builtin" as const }];
const taskYaml = "metadata:\n  name: task\nnodes: []\n";
const ok = { valid: true, problems: [] };

const view = async () => {
  const w = mount(FlowsView, { global: { stubs: { CodeEditor: Editor } } });
  await flushPromises();
  return w;
};
const click = async (w: Awaited<ReturnType<typeof view>>, text: string) => {
  await w.findAll("button").find((b) => b.text().includes(text))!.trigger("click");
  await flushPromises();
};

beforeEach(() => {
  vi.resetAllMocks();
  session.role = "owner";
  Api.flows.mockResolvedValue(builtin);
  Api.studioFlows.mockResolvedValue([{ name: "mine", draft: { name: "mine", revision: 2, updated_at: "" }, latest_version: 1 }]);
  Api.flowSource.mockResolvedValue({ name: "task", source: "builtin", yaml: taskYaml });
  Api.validateFlow.mockResolvedValue(ok);
  window.confirm = vi.fn(() => true);
});

describe("Flows page", () => {
  it("lists the owner's Flows and the built-in ones, and opens a built-in read only", async () => {
    const w = await view();
    expect(w.text()).toContain("mine");
    expect(w.text()).toContain("draft 2");
    await click(w, "task");
    expect(w.get("[data-testid=editor]").attributes("readonly")).toBeDefined();
    expect(w.text()).toContain("Built in: read only");
    expect(w.text()).not.toContain("Publish");
  });

  it("starts a new Flow as a renamed copy, saves it as revision 0 -> 1, and offers it to publish once it checks out", async () => {
    Api.saveDraft.mockResolvedValue({ name: "fresh", revision: 1, updated_at: "" });
    const w = await view();
    await w.get("#flow-new-name").setValue("fresh");
    await w.get("form.new").trigger("submit");
    await flushPromises();
    expect((w.get("[data-testid=editor]").element as HTMLTextAreaElement).value).toBe("metadata:\n  name: fresh\nnodes: []\n");
    await click(w, "Save draft");
    expect(Api.saveDraft).toHaveBeenCalledWith("fresh", "metadata:\n  name: fresh\nnodes: []\n", 0);
    expect(w.text()).toContain("Draft saved (revision 1)");
  });

  it("refuses a taken or malformed name before asking the daemon", async () => {
    const w = await view();
    await w.get("#flow-new-name").setValue("task");
    expect(w.text()).toContain("already a Flow named task");
    expect(w.get("form.new button.primary").attributes("disabled")).toBeDefined();
    await w.get("#flow-new-name").setValue("Bad Name");
    expect(w.text()).toContain("lowercase");
  });

  it("shows the daemon's problems with their line, and does not offer Publish while there are errors", async () => {
    Api.studioFlow.mockResolvedValue({ name: "mine", draft: { name: "mine", revision: 2, updated_at: "", yaml: "x: 1\n" }, versions: [{ version: 1, published_at: "" }], latest: { version: 1, yaml: "y", published_at: "" } });
    Api.validateFlow.mockResolvedValue({ valid: false, problems: [{ severity: "error", message: "unknown agent profile \"wizard\"", node: "implement", line: 12 }] });
    const w = await view();
    await click(w, "mine");
    expect(w.text()).toContain("1 problem");
    expect(w.text()).toContain("line 12");
    expect(w.text()).toContain("unknown agent profile");
    expect(w.findAll("button").find((b) => b.text() === "Publish")!.attributes("disabled")).toBeDefined();
  });

  it("publishes a valid draft and says the version", async () => {
    Api.studioFlow.mockResolvedValue({ name: "mine", draft: { name: "mine", revision: 2, updated_at: "", yaml: "x: 1\n" }, versions: [], latest: null });
    Api.publishFlow.mockResolvedValue({ name: "mine", version: 1, problems: [] });
    const w = await view();
    await click(w, "mine");
    await click(w, "Publish");
    expect(Api.saveDraft).not.toHaveBeenCalled(); // nothing unsaved
    expect(Api.publishFlow).toHaveBeenCalledWith("mine", 2);
    expect(w.text()).toContain("Published “mine” as version 1");
  });

  it("says so when the draft was changed in another tab, and blocks saving", async () => {
    Api.studioFlow.mockResolvedValue({ name: "mine", draft: { name: "mine", revision: 2, updated_at: "", yaml: "x: 1\n" }, versions: [], latest: null });
    Api.saveDraft.mockRejectedValue(new ApiError(409, "stale_revision", "the draft is at revision 3, not 2: reload it"));
    const w = await view();
    await click(w, "mine");
    await w.get("[data-testid=editor]").setValue("x: 2\n");
    await click(w, "Save draft");
    expect(w.text()).toContain("changed somewhere else");
    expect(w.findAll("button").find((b) => b.text() === "Save draft")!.attributes("disabled")).toBeDefined();
  });

  it("is read only on a phone: no Studio list, no new Flow", async () => {
    session.role = "device";
    const w = await view();
    expect(Api.studioFlows).not.toHaveBeenCalled();
    expect(w.text()).toContain("written at a computer");
    expect(w.find("form.new").exists()).toBe(false);
  });
});

describe("Flows page: dry run", () => {
  const flowDef = { metadata: { name: "mine" }, params: { max_fix_iterations: { default: 3 } }, nodes: [{ id: "loop", type: "loop", body: [{ id: "implement", type: "agent" }, { id: "verify", type: "action" }] }], edges: ["loop"] };

  it("sends the chosen outcomes and shows the steps and how it ends", async () => {
    Api.studioFlow.mockResolvedValue({ name: "mine", draft: { name: "mine", revision: 2, updated_at: "", yaml: "x: 1\n" }, versions: [], latest: null });
    Api.validateFlow.mockResolvedValue({ valid: true, problems: [], flow: flowDef });
    Api.simulateFlow.mockResolvedValue({
      valid: true,
      problems: [],
      simulation: { result: "done", steps: [{ kind: "run", node: "implement", type: "agent", iteration: 1, passed: true }, { kind: "run", node: "verify", type: "action", iteration: 1, passed: false }, { kind: "run", node: "implement", type: "agent", iteration: 2, passed: true }, { kind: "run", node: "verify", type: "action", iteration: 2, passed: true }] },
    });
    const w = await view();
    await click(w, "mine");
    expect(w.text()).toContain("verify fails first");
    await w.get('input[aria-label="times it fails first"]').setValue(1);
    await click(w, "Dry run");
    expect(Api.simulateFlow).toHaveBeenCalledWith("x: 1\n", { max_fix_iterations: 3 }, { verify: [false, true] });
    expect(w.text()).toContain("round 2");
    expect(w.text()).toContain("reports failure");
    expect(w.text()).toContain("It would finish.");
  });
});

describe("Flows page: canvas", () => {
  const def = {
    metadata: { name: "mine" },
    params: {},
    nodes: [{ id: "plan", type: "agent", profile: "planner" }, { id: "build", type: "agent", profile: "implementer" }],
    edges: ["plan -> build"],
  };
  const open = async () => {
    Api.studioFlow.mockResolvedValue({ name: "mine", draft: { name: "mine", revision: 2, updated_at: "", yaml: "old\n" }, versions: [], latest: null });
    Api.validateFlow.mockResolvedValue({ valid: true, problems: [], flow: def, catalog: { profiles: ["planner", "implementer", "reviewer"] } });
    const w = await view();
    await click(w, "mine");
    return w;
  };

  it("draws the Flow once the text checks, and shows a step's properties when it is clicked", async () => {
    const w = await open();
    expect(w.findAll("g.card")).toHaveLength(2);
    expect(w.text()).toContain("Click a step to edit it here");
    await w.findAll("g.card")[0]!.trigger("click");
    expect(w.get(".props").text()).toContain("plan");
    expect((w.get("select[id^=p-profile]").element as HTMLSelectElement).value).toBe("planner");
  });

  it("sends a gesture to the daemon and puts the text it returns into the editor, then checks it", async () => {
    const w = await open();
    Api.editFlow.mockResolvedValue({ yaml: "new text\n", node: "plan" });
    await w.findAll("g.card")[0]!.trigger("click");
    const select = w.get("select[id^=p-profile]");
    (select.element as HTMLSelectElement).value = "reviewer";
    await select.trigger("change");
    await flushPromises();
    expect(Api.editFlow).toHaveBeenCalledWith("old\n", { op: "set", node: "plan", field: "profile", value: "reviewer" });
    expect((w.get("[data-testid=editor]").element as HTMLTextAreaElement).value).toBe("new text\n");
    expect(Api.validateFlow).toHaveBeenLastCalledWith("new text\n");
  });

  it("adds a step after the selected one, and a refused gesture says why and changes nothing", async () => {
    const w = await open();
    await w.findAll("g.card")[1]!.trigger("click");
    Api.editFlow.mockRejectedValueOnce(new ApiError(422, "cannot_edit", "\"build\" is already last"));
    await click(w, "Move earlier");
    expect(w.text()).toContain("already last");
    expect((w.get("[data-testid=editor]").element as HTMLTextAreaElement).value).toBe("old\n");
    Api.editFlow.mockResolvedValue({ yaml: "added\n", node: "agent" });
    await click(w, "Add after build");
    expect(Api.editFlow).toHaveBeenLastCalledWith("old\n", { op: "add", type: "agent", after: "build" });
  });

  it("is read only for a built-in: no tools and disabled fields", async () => {
    Api.validateFlow.mockResolvedValue({ valid: true, problems: [], flow: def, catalog: {} });
    const w = await view();
    await click(w, "task");
    expect(w.findAll("g.card")).toHaveLength(2);
    expect(w.text()).not.toContain("Add a step");
    await w.findAll("g.card")[0]!.trigger("click");
    expect(w.get("input[id^=p-name]").attributes("disabled")).toBeDefined();
    expect(w.text()).not.toContain("Remove");
  });

  it("keeps drawing a Flow that reads but has a problem, and marks the step the checker names", async () => {
    const w = await open();
    Api.validateFlow.mockResolvedValue({ valid: false, problems: [{ severity: "error", message: "unknown action", node: "build", line: 5 }], flow: null, readable: def });
    await w.get("[data-testid=editor]").setValue("changed");
    await new Promise((r) => setTimeout(r, 450));
    await flushPromises();
    expect(w.findAll("g.card")).toHaveLength(2);
    expect(w.findAll("g.card.error")).toHaveLength(1);
    expect(w.get("g.card.error").text()).toContain("build");
  });

  it("shows no picture of text that does not parse", async () => {
    const w = await open();
    Api.validateFlow.mockResolvedValue({ valid: false, problems: [{ severity: "error", message: "bad yaml", line: 1 }], flow: null });
    await w.get("[data-testid=editor]").setValue("garbage: [");
    await new Promise((r) => setTimeout(r, 450));
    await flushPromises();
    expect(w.findAll("g.card")).toHaveLength(0);
    expect(w.text()).toContain("fix the problems first");
  });
});
