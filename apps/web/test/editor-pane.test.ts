// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h } from "vue";
import { ApiError } from "../src/api/client.ts";

const Api = vi.hoisted(() => ({ files: vi.fn(), file: vi.fn(), saveFile: vi.fn(), diff: vi.fn() }));
vi.mock("../src/api/client.ts", async (original) => ({ ...(await original<typeof import("../src/api/client.ts")>()), Api }));

import EditorPane from "../src/components/EditorPane.vue";
import { session } from "../src/state.ts";

/** CodeMirror needs a real layout engine (it is tried in a real browser); the pane is tested against a stand-in with the same props and events. */
const CodeEditor = defineComponent({
  props: { modelValue: String, readonly: Boolean, path: String, changes: Object },
  emits: ["update:modelValue", "save"],
  setup: (props, { emit }) => () => h("textarea", { class: "stub", disabled: props.readonly, value: props.modelValue, onInput: (e: Event) => emit("update:modelValue", (e.target as HTMLTextAreaElement).value) }),
});
const file = (path: string, over = {}) => ({ path, size: 5, text: `text of ${path}`, truncated: false, version: `v-${path}`, holder: "human" as const, ...over });

beforeEach(() => {
  vi.resetAllMocks();
  Object.assign(session, { signedIn: true, role: "owner", terminal: true, edit: true });
  Api.files.mockImplementation(async (_w: string, dir: string) => dir === "src" ? { path: "src", entries: [{ name: "a.ts", kind: "file" }], truncated: false }
    : { path: "", entries: [{ name: "src", kind: "dir" }, { name: "README.md", kind: "file" }, { name: ".env", kind: "file", hidden: "secret" }], truncated: false });
  Api.file.mockImplementation(async (_w: string, path: string) => file(path));
  Api.diff.mockResolvedValue({ base: "abc", files: [], omitted: 0 });
});

const mountPane = async () => {
  const w = mount(EditorPane, { props: { workspaceId: "ws_1" }, global: { stubs: { CodeEditor } } });
  await flushPromises();
  return w;
};
const row = (w: Awaited<ReturnType<typeof mountPane>>, name: string) => w.findAll(".oe-row").find((r) => r.text().includes(name))!;

describe("EditorPane", () => {
  it("shows the tree, opens folders and files, and does not open a secret file", async () => {
    const w = await mountPane();
    expect(w.findAll(".oe-row .oe-name").map((r) => r.text())).toEqual(["src", ".env", "README.md"]);
    expect(row(w, ".env").attributes("disabled")).toBeDefined();
    await row(w, "src").trigger("click");
    await flushPromises();
    await row(w, "a.ts").trigger("click");
    await flushPromises();
    expect(Api.file).toHaveBeenCalledWith("ws_1", "src/a.ts");
    expect((w.find(".stub").element as HTMLTextAreaElement).value).toBe("text of src/a.ts");
    expect(w.find(".oe-tab.on").text()).toContain("a.ts");
  });

  it("saves with the version it read, clears the unsaved mark, and keeps one tab per file", async () => {
    Api.saveFile.mockResolvedValue({ path: "README.md", bytes: 3, previous_bytes: 5, version: "v2" });
    const w = await mountPane();
    await row(w, "README.md").trigger("click");
    await flushPromises();
    await row(w, "README.md").trigger("click");
    expect(w.findAll(".oe-tab").length).toBe(1);
    await w.find(".stub").setValue("new");
    expect(w.find(".oe-dot").exists()).toBe(true);
    await w.find(".oe-status .primary").trigger("click");
    await flushPromises();
    expect(Api.saveFile).toHaveBeenCalledWith("ws_1", { path: "README.md", text: "new", version: "v-README.md" });
    expect(w.find(".oe-dot").exists()).toBe(false);
    expect(w.text()).toContain("Saved README.md.");
  });

  it("keeps the text and offers a reload when the file changed on disk", async () => {
    Api.saveFile.mockRejectedValue(new ApiError(409, "changed", "changed"));
    const w = await mountPane();
    await row(w, "README.md").trigger("click");
    await flushPromises();
    await w.find(".stub").setValue("mine");
    await w.find(".oe-status .primary").trigger("click");
    await flushPromises();
    expect(w.find("[role=alert]").text()).toContain("changed on disk");
    expect((w.find(".stub").element as HTMLTextAreaElement).value).toBe("mine");
    Api.file.mockResolvedValue(file("README.md", { text: "disk", version: "v9" }));
    await w.find("[role=alert] button").trigger("click");
    await flushPromises();
    expect((w.find(".stub").element as HTMLTextAreaElement).value).toBe("disk");
    expect(w.find(".oe-dot").exists()).toBe(false);
  });

  it("is read only while an agent holds the workspace, for a long file, and without the grant", async () => {
    Api.file.mockResolvedValue(file("README.md", { holder: "agent" }));
    let w = await mountPane();
    await row(w, "README.md").trigger("click");
    await flushPromises();
    expect(w.find(".stub").attributes("disabled")).toBeDefined();
    expect(w.text()).toContain("An agent holds this workspace");
    expect(w.find(".oe-status .primary").exists()).toBe(false);
    Api.file.mockResolvedValue(file("README.md", { truncated: true }));
    w = await mountPane();
    await row(w, "README.md").trigger("click");
    await flushPromises();
    expect(w.text()).toContain("only the start is shown");
    session.edit = false;
    Api.file.mockResolvedValue(file("README.md"));
    w = await mountPane();
    await row(w, "README.md").trigger("click");
    await flushPromises();
    expect(w.text()).toContain("has not allowed file edits");
  });

  it("marks the files the agent changed, draws them in the code and links to the diff", async () => {
    Api.diff.mockResolvedValue({ base: "abc", omitted: 0, files: [{ path: "README.md", status: "modified", binary: false, truncated: false, additions: 1, deletions: 1, hunks: [{ header: "@@", lines: [
      { kind: "context", old: 1, new: 1, text: "a" }, { kind: "del", old: 2, new: null, text: "old" }, { kind: "add", old: null, new: 2, text: "new" }] }] },
      { path: "src/a.ts", status: "added", binary: false, truncated: false, additions: 1, deletions: 0, hunks: [] }] });
    const w = await mountPane();
    expect(row(w, "README.md").find(".oe-chg").text()).toBe("M");
    expect(row(w, "src").find(".oe-chg").exists()).toBe(true);
    await row(w, "README.md").trigger("click");
    await flushPromises();
    expect(w.findComponent(CodeEditor).props("changes")).toEqual({ added: [2], removed: [{ before: 2, lines: ["old"] }] });
    expect(w.find(".oe-changes").text()).toContain("+1");
    await w.find(".oe-changes .link:last-child").trigger("click");
    expect(w.emitted("review")).toEqual([["README.md"]]);
    await w.find(".oe-changes .link").trigger("click"); // hide
    expect(w.findComponent(CodeEditor).props("changes")).toEqual({ added: [], removed: [] });
    await w.find(".oe-changes .link").trigger("click"); // show again
    await w.find(".stub").setValue("edited"); // unsaved edits: the marks are for the file on disk, so the editor keeps its own
    expect(w.findComponent(CodeEditor).props("changes")).toBeUndefined();
  });

  it("asks before closing a tab with unsaved changes", async () => {
    const w = await mountPane();
    await row(w, "README.md").trigger("click");
    await flushPromises();
    await w.find(".stub").setValue("x");
    const ask = vi.fn(() => false);
    window.confirm = ask;
    await w.find(".oe-x").trigger("click");
    expect(w.findAll(".oe-tab").length).toBe(1);
    ask.mockReturnValue(true);
    await w.find(".oe-x").trigger("click");
    expect(w.findAll(".oe-tab").length).toBe(0);
    expect(w.text()).toContain("Pick a file");
  });
});
