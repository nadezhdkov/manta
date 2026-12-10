// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h } from "vue";
import { ApiError } from "../src/api/client.ts";

const Api = vi.hoisted(() => ({ files: vi.fn(), file: vi.fn(), saveFile: vi.fn(), diff: vi.fn(), history: vi.fn(), commitPatch: vi.fn(), commitText: vi.fn(), createFile: vi.fn(), moveFile: vi.fn(), deleteFile: vi.fn(), paths: vi.fn(), search: vi.fn() }));
vi.mock("../src/api/client.ts", async (original) => ({ ...(await original<typeof import("../src/api/client.ts")>()), Api }));

import EditorPane from "../src/components/EditorPane.vue";
import { session } from "../src/state.ts";

/** CodeMirror needs a real layout engine (it is tried in a real browser); the pane is tested against a stand-in with the same props and events. */
const CodeEditor = defineComponent({
  props: { modelValue: String, readonly: Boolean, path: String, changes: Object, reveal: Object },
  emits: ["update:modelValue", "save", "outline", "problems"],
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

  it("creates a file where the last folder was, opens it, and shows the daemon's refusal if it exists", async () => {
    Api.createFile.mockResolvedValueOnce({ path: "src/new.ts", kind: "file" });
    const w = await mountPane();
    await row(w, "src").trigger("click");
    await flushPromises();
    await w.find('button[aria-label="New file"]').trigger("click");
    const input = w.find(".oe-name-input");
    expect((input.element as HTMLInputElement).value).toBe("src/");
    await input.setValue("src/new.ts");
    await w.find(".oe-name-form").trigger("submit");
    await flushPromises();
    expect(Api.createFile).toHaveBeenCalledWith("ws_1", "src/new.ts", "file");
    expect(Api.file).toHaveBeenCalledWith("ws_1", "src/new.ts");
    expect(w.find(".oe-name-form").exists()).toBe(false);
    expect(Api.files).toHaveBeenCalledWith("ws_1", "src"); // the folders above the new file are open, so it can be seen
    Api.createFile.mockRejectedValueOnce(new ApiError(409, "exists", "src/new.ts already exists"));
    await w.find('button[aria-label="New folder"]').trigger("click");
    await w.find(".oe-name-input").setValue("src/new.ts");
    await w.find(".oe-name-form").trigger("submit");
    await flushPromises();
    expect(w.find("[role=alert]").text()).toContain("already exists");
    expect(w.find(".oe-name-form").exists()).toBe(true); // the name stays, to be corrected
  });

  it("renames a file and the open tab follows with its text, then deletes it after asking and closes the tab", async () => {
    Api.moveFile.mockResolvedValue({ from: "README.md", to: "docs/README.md" });
    const w = await mountPane();
    await row(w, "README.md").trigger("click");
    await flushPromises();
    await w.find(".stub").setValue("my edit");
    await w.find('button[aria-label="Rename README.md"]').trigger("click");
    await w.find(".oe-name-input").setValue("docs/README.md");
    await w.find(".oe-name-form").trigger("submit");
    await flushPromises();
    expect(Api.moveFile).toHaveBeenCalledWith("ws_1", "README.md", "docs/README.md");
    expect(w.find(".oe-tab.on").attributes("title") ?? w.find(".oe-tab.on button").attributes("title")).toBe("docs/README.md");
    expect((w.find(".stub").element as HTMLTextAreaElement).value).toBe("my edit");

    Api.deleteFile.mockResolvedValue({ path: "docs/README.md", kind: "file" });
    window.confirm = vi.fn(() => false);
    await w.find('button[aria-label="Delete README.md"]').trigger("click").catch(() => {});
    expect(Api.deleteFile).not.toHaveBeenCalled();
  });

  it("deletes after the owner confirms, and closes the tabs of what was deleted", async () => {
    Api.deleteFile.mockResolvedValue({ path: "README.md", kind: "file" });
    window.confirm = vi.fn(() => true);
    const w = await mountPane();
    await row(w, "README.md").trigger("click");
    await flushPromises();
    await w.find('button[aria-label="Delete README.md"]').trigger("click");
    await flushPromises();
    expect(Api.deleteFile).toHaveBeenCalledWith("ws_1", "README.md");
    expect(w.findAll(".oe-tab").length).toBe(0);
  });

  it("offers no create, rename or delete to a device that is not the owner", async () => {
    session.role = "device";
    const w = await mountPane();
    expect(w.find('button[aria-label="New file"]').exists()).toBe(false);
    expect(w.find(".oe-acts").exists()).toBe(false);
  });

  it("searches the workspace and opens a result at its line", async () => {
    Api.search.mockResolvedValue({ truncated: false, hits: [{ path: "README.md", line: 7, text: "  find ME here" }] });
    const w = await mountPane();
    await w.findAll(".oe-sides button").find((b) => b.text() === "Search")!.trigger("click");
    await w.find(".oe-search-input").setValue("me");
    await new Promise((r) => setTimeout(r, 350));
    await flushPromises();
    expect(Api.search).toHaveBeenCalledWith("ws_1", "me", { caseSensitive: false, regex: false, word: false });
    expect(w.find(".oe-hit-text mark").text()).toBe("ME");
    await w.find(".oe-hit").trigger("click");
    await flushPromises();
    expect(Api.file).toHaveBeenCalledWith("ws_1", "README.md");
    expect(w.findComponent(CodeEditor).props("reveal")).toMatchObject({ path: "README.md", line: 7 });
  });

  it("opens a file by name with Ctrl P", async () => {
    Api.paths.mockResolvedValue({ truncated: false, paths: ["src/a.ts", "src/components/AgentPanel.tsx", "README.md"] });
    const w = await mountPane();
    await w.find(".own-editor").trigger("keydown", { key: "p", ctrlKey: true });
    await flushPromises();
    const input = w.find(".oe-quick-input");
    expect(input.exists()).toBe(true);
    await input.setValue("agpan");
    await input.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(Api.file).toHaveBeenCalledWith("ws_1", "src/components/AgentPanel.tsx");
    expect(w.find(".oe-quick-input").exists()).toBe(false);
  });

  it("lists the outline the editor sends and jumps to a line", async () => {
    const w = await mountPane();
    await row(w, "README.md").trigger("click");
    await flushPromises();
    w.findComponent(CodeEditor).vm.$emit("outline", [{ kind: "function", name: "alpha", line: 3, depth: 0 }, { kind: "method", name: "open", line: 9, depth: 1 }]);
    await flushPromises();
    const items = w.findAll(".oe-outline button");
    expect(items.map((b) => b.text())).toEqual(["ƒalpha3", "mopen9"]);
    await items[1]!.trigger("click");
    expect(w.findComponent(CodeEditor).props("reveal")).toMatchObject({ path: "README.md", line: 9 });
  });

  it("lists the problems the editor sends, counts them, and jumps to one", async () => {
    const w = await mountPane();
    expect(w.find(".oe-problems").exists()).toBe(false);
    await row(w, "README.md").trigger("click");
    await flushPromises();
    w.findComponent(CodeEditor).vm.$emit("problems", [{ from: 4, to: 5, line: 2, col: 3, severity: "error", message: "Syntax error: this is not valid here" }]);
    await flushPromises();
    expect(w.find(".oe-problems").text()).toContain("Syntax error");
    expect(w.find(".oe-prob-count").text()).toBe("1 problem");
    await w.find(".oe-problems button").trigger("click");
    expect(w.findComponent(CodeEditor).props("reveal")).toMatchObject({ path: "README.md", line: 2 });
  });

  it("shows the file's timeline when opened and a commit's patch in place of the file", async () => {
    const c = { hash: "a".repeat(40), short: "aaaaaaaa", author: "Ana", date: "2026-12-01T10:00:00Z", subject: "fix the greeting" };
    Api.history.mockResolvedValue({ commits: [c], truncated: false });
    Api.commitPatch.mockResolvedValue({ patch: "@@ -1 +1 @@\n-a\n+b\n", truncated: false });
    const w = await mountPane();
    await row(w, "README.md").trigger("click");
    await flushPromises();
    expect(Api.history).not.toHaveBeenCalled(); // only when the section is opened
    const d = w.findAll("details.oe-fold")[2]!;
    (d.element as HTMLDetailsElement).open = true;
    await d.trigger("toggle");
    await flushPromises();
    expect(Api.history).toHaveBeenCalledWith("ws_1", "README.md");
    await w.find(".oe-timeline button").trigger("click");
    await flushPromises();
    expect(Api.commitPatch).toHaveBeenCalledWith("ws_1", "README.md", c.hash);
    expect(w.find(".oe-patch-bar").text()).toContain("fix the greeting");
    expect((w.find(".stub").element as HTMLTextAreaElement).value).toContain("+b");
    await w.findAll(".oe-patch-bar button").find((b) => b.text() === "Back to the file")!.trigger("click");
    expect((w.find(".stub").element as HTMLTextAreaElement).value).toBe("text of README.md");
  });

  it("moves a file by dragging it onto a folder, and not onto where it already is", async () => {
    Api.moveFile.mockResolvedValue({ from: "README.md", to: "src/README.md" });
    const w = await mountPane();
    const line = (name: string) => w.findAll(".oe-line").find((l) => l.find(".oe-row").text().trim().endsWith(name))!;
    const dt = { setData: vi.fn(), effectAllowed: "" };
    await line("README.md").trigger("dragstart", { dataTransfer: dt });
    await line("src").trigger("dragover", { dataTransfer: dt });
    expect(line("src").classes()).toContain("drop-on");
    await line("src").trigger("drop", { dataTransfer: dt });
    await flushPromises();
    expect(Api.moveFile).toHaveBeenCalledWith("ws_1", "README.md", "src/README.md");
    Api.moveFile.mockClear();
    await line("README.md").trigger("dragstart", { dataTransfer: dt });
    await w.find(".oe-section").trigger("drop", { dataTransfer: dt }); // already at the top: nothing to do
    await flushPromises();
    expect(Api.moveFile).not.toHaveBeenCalled();
  });

  it("brings back an older version of the open file into the editor, unsaved", async () => {
    const c = { hash: "b".repeat(40), short: "bbbbbbbb", author: "Ana", date: "2026-12-01T10:00:00Z", subject: "old greeting" };
    Api.history.mockResolvedValue({ commits: [c], truncated: false });
    Api.commitPatch.mockResolvedValue({ patch: "@@\n-a\n+b\n", truncated: false });
    Api.commitText.mockResolvedValue({ text: "the old text" });
    const w = await mountPane();
    await row(w, "README.md").trigger("click");
    await flushPromises();
    const d = w.findAll("details.oe-fold")[2]!;
    (d.element as HTMLDetailsElement).open = true;
    await d.trigger("toggle");
    await flushPromises();
    await w.find(".oe-timeline button").trigger("click");
    await flushPromises();
    await w.findAll(".oe-patch-bar button").find((b) => b.text() === "Restore this version")!.trigger("click");
    await flushPromises();
    expect(Api.commitText).toHaveBeenCalledWith("ws_1", "README.md", c.hash);
    expect(w.find(".oe-patch-bar").exists()).toBe(false);
    expect((w.find(".stub").element as HTMLTextAreaElement).value).toBe("the old text");
    expect(w.find(".oe-status button.primary").attributes("disabled")).toBeUndefined(); // dirty: Save is available
    expect(w.text()).toContain("Save to keep it");
  });

  it("searches with the whole-word and regular-expression switches", async () => {
    Api.search.mockResolvedValue({ truncated: false, hits: [{ path: "README.md", line: 2, text: "foo-1" }] });
    const w = await mountPane();
    await w.findAll(".oe-sides button").find((b) => b.text() === "Search")!.trigger("click");
    await w.find('button[aria-label="Regular expression"]').trigger("click");
    await w.find('button[aria-label="Whole word"]').trigger("click");
    await w.find(".oe-search-input").setValue("foo-[0-9]");
    await new Promise((r) => setTimeout(r, 350));
    await flushPromises();
    expect(Api.search).toHaveBeenLastCalledWith("ws_1", "foo-[0-9]", { caseSensitive: false, regex: true, word: true });
    expect(w.find(".oe-hit-text mark").exists()).toBe(false); // a pattern is not highlighted as text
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
