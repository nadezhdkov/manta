// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/api/client.ts";

const Api = vi.hoisted(() => ({ files: vi.fn(), file: vi.fn(), saveFile: vi.fn() }));
vi.mock("../src/api/client.ts", async (original) => ({ ...(await original<typeof import("../src/api/client.ts")>()), Api }));

import { defineComponent, h } from "vue";
import FilesPanel from "../src/components/FilesPanel.vue";
import { session } from "../src/state.ts";

/** CodeMirror needs a real layout engine; the panel is tested against a stand-in with the same props and events (CodeEditor itself is tried in a real browser). */
const CodeEditor = defineComponent({
  props: { modelValue: String, readonly: Boolean },
  emits: ["update:modelValue"],
  setup: (props, { emit }) => () => props.readonly ? h("pre", { class: "code-src" }, props.modelValue) : h("textarea", { value: props.modelValue, onInput: (e: Event) => emit("update:modelValue", (e.target as HTMLTextAreaElement).value) }),
});
const file = (over = {}) => ({ path: "src/a.ts", size: 20, text: "line one\nline two\n", truncated: false, version: "v1", holder: "human" as const, ...over });

beforeEach(() => {
  vi.resetAllMocks();
  Object.assign(session, { signedIn: true, role: "device", deviceId: "dev_1", terminal: false, edit: false });
  Api.files.mockImplementation(async (_w: string, dir: string) => dir === "src" ? { path: "src", entries: [{ name: "a.ts", kind: "file", size: 20 }], truncated: false } : { path: "", entries: [{ name: "src", kind: "dir" }, { name: ".env", kind: "file", size: 9, hidden: "secret" }, { name: "l", kind: "link" }], truncated: false });
  Api.file.mockResolvedValue(file());
});

const open = async () => {
  const w = mount(FilesPanel, { props: { workspaceId: "ws_1" }, global: { stubs: { CodeEditor } } });
  await flushPromises();
  return w;
};

describe("FilesPanel", () => {
  it("lists a folder, marks secrets as hidden and does not open them or links, and walks into folders", async () => {
    const w = await open();
    const rows = w.findAll(".file-row");
    expect(rows.map((r) => r.find(".file-name").text())).toEqual(["src/", ".env", "l"]);
    expect(rows[1]!.attributes("disabled")).toBeDefined();
    expect(rows[1]!.text()).toContain("looks like a secret");
    expect(rows[2]!.attributes("disabled")).toBeDefined();
    await rows[0]!.trigger("click");
    await flushPromises();
    expect(w.find(".file-name").text()).toBe("a.ts");
    expect(w.find(".crumb.on").exists()).toBe(false);
    expect(Api.file).not.toHaveBeenCalled();
  });

  it("shows a file as text, view only without the grant", async () => {
    const w = await open();
    await w.findAll(".file-row")[0]!.trigger("click");
    await flushPromises();
    await w.find(".file-row").trigger("click");
    await flushPromises();
    expect(Api.file).toHaveBeenCalledWith("ws_1", "src/a.ts");
    expect(w.find(".code-src").text()).toBe("line one\nline two");
    expect(w.text()).toContain("View only");
    expect(w.findAll("button").some((b) => b.text() === "Edit")).toBe(false);
  });

  const openFile = async () => {
    const w = await open();
    await w.findAll(".file-row")[0]!.trigger("click");
    await flushPromises();
    await w.find(".file-row").trigger("click");
    await flushPromises();
    return w;
  };
  const button = (w: Awaited<ReturnType<typeof open>>, label: string) => w.findAll("button").find((b) => b.text() === label)!;

  it("edits and saves with the version it read, when the phone has the grant", async () => {
    session.edit = true;
    Api.saveFile.mockResolvedValue({ path: "src/a.ts", bytes: 9, previous_bytes: 18, version: "v2" });
    const w = await openFile();
    await button(w, "Edit").trigger("click");
    await w.find("textarea").setValue("new text\n");
    await button(w, "Save").trigger("click");
    await flushPromises();
    expect(Api.saveFile).toHaveBeenCalledWith("ws_1", { path: "src/a.ts", text: "new text\n", version: "v1" });
    expect(w.find("textarea").exists()).toBe(false);
    expect(w.find(".code-src").text()).toBe("new text");
    expect(w.text()).toContain("Saved.");
  });

  it("keeps the draft and says why when the save is refused (the file changed, or an agent holds it)", async () => {
    session.edit = true;
    Api.saveFile.mockRejectedValue(new ApiError(409, "changed", "the file changed since you opened it; open it again"));
    const w = await openFile();
    await button(w, "Edit").trigger("click");
    await w.find("textarea").setValue("mine");
    await button(w, "Save").trigger("click");
    await flushPromises();
    expect(w.find("[role=alert]").text()).toContain("changed since you opened");
    expect((w.find("textarea").element as HTMLTextAreaElement).value).toBe("mine");
    await button(w, "Cancel").trigger("click");
    expect(w.find("textarea").exists()).toBe(false);
  });

  it("offers no edit while an agent holds the workspace, nor for a file that was only shown in part", async () => {
    session.edit = true;
    Api.file.mockResolvedValue(file({ holder: "agent" }));
    let w = await openFile();
    expect(w.findAll("button").some((b) => b.text() === "Edit")).toBe(false);
    expect(w.text()).toContain("An agent holds this workspace");
    Api.file.mockResolvedValue(file({ truncated: true }));
    w = await openFile();
    expect(w.findAll("button").some((b) => b.text() === "Edit")).toBe(false);
    expect(w.text()).toContain("only the start is shown");
  });

  it("shows the daemon's refusal for a binary file", async () => {
    Api.file.mockRejectedValue(new ApiError(415, "binary_file", "this looks like a binary file"));
    const w = await openFile();
    expect(w.find("[role=alert]").text()).toContain("binary");
  });
});
