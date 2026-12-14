// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory, createRouter } from "vue-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { KEYS, applyCtrl } from "../src/lib/keys.ts";
import { watchKeyboard } from "../src/lib/viewport.ts";

const Api = vi.hoisted(() => ({ runs: vi.fn(), workspaces: vi.fn(), approvals: vi.fn(), terminals: vi.fn(), openTerminal: vi.fn(), terminalInput: vi.fn(), terminalResize: vi.fn(), closeTerminal: vi.fn(), run: vi.fn(), flow: vi.fn(), chat: vi.fn() }));
vi.mock("../src/api/client.ts", async (original) => ({ ...(await original<typeof import("../src/api/client.ts")>()), Api }));

import App from "../src/App.vue";
import KeyRow from "../src/components/KeyRow.vue";
import MoreView from "../src/views/MoreView.vue";
import { session } from "../src/state.ts";

describe("terminal keys", () => {
  it("sends the bytes a terminal expects", () => {
    const by = Object.fromEntries(KEYS.map((k) => [k.id, k.data]));
    expect(by).toMatchObject({ esc: "\x1b", tab: "\t", up: "\x1b[A", down: "\x1b[B", right: "\x1b[C", left: "\x1b[D", pipe: "|", tilde: "~", dash: "-", slash: "/", "ctrl-c": "\x03" });
  });
  it("turns Ctrl + a letter into its control code, and leaves everything else alone", () => {
    expect([applyCtrl("c"), applyCtrl("C"), applyCtrl("a"), applyCtrl("z"), applyCtrl("["), applyCtrl("\\")]).toEqual(["\x03", "\x03", "\x01", "\x1a", "\x1b", "\x1c"]);
    expect([applyCtrl("1"), applyCtrl("\x1b[A"), applyCtrl("ls -la"), applyCtrl("")]).toEqual(["1", "\x1b[A", "ls -la", ""]);
  });
});

describe("KeyRow", () => {
  it("emits the key's bytes, toggles Ctrl, and is a toolbar of 44 px-class buttons without taking focus", async () => {
    const w = mount(KeyRow, { props: { ctrl: false } });
    expect(w.attributes("role")).toBe("toolbar");
    await w.find('[aria-label="Escape"]').trigger("click");
    await w.find('[aria-label="Arrow up"]').trigger("click");
    expect(w.emitted("key")).toEqual([["\x1b"], ["\x1b[A"]]);
    await w.find(".key.ctrl").trigger("click");
    expect(w.emitted("ctrl")).toHaveLength(1);
    await w.setProps({ ctrl: true });
    expect(w.find(".key.ctrl").attributes("aria-pressed")).toBe("true");
    const down = new Event("pointerdown", { cancelable: true });
    w.find(".key").element.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true); // keeps the keyboard open
  });
});

describe("watchKeyboard", () => {
  it("publishes the visible height and marks the page while the keyboard is up, then cleans up", () => {
    const root = document.createElement("div");
    const listeners: (() => void)[] = [];
    const vv = { height: 800, addEventListener: (_: string, f: () => void) => listeners.push(f), removeEventListener: vi.fn() } as unknown as VisualViewport;
    const stop = watchKeyboard(root, vv, () => 800);
    expect(root.style.getPropertyValue("--vvh")).toBe("800px");
    expect(root.classList.contains("kb-open")).toBe(false);
    (vv as { height: number }).height = 420;
    listeners.forEach((f) => f());
    expect(root.style.getPropertyValue("--vvh")).toBe("420px");
    expect(root.classList.contains("kb-open")).toBe(true);
    stop();
    expect(root.style.getPropertyValue("--vvh")).toBe("");
    expect(root.classList.contains("kb-open")).toBe(false);
  });
  it("does nothing without a visual viewport", () => {
    expect(() => watchKeyboard(document.createElement("div"), null)()).not.toThrow();
  });
});

const page = { template: "<div>page</div>" };
const routerFor = () => createRouter({ history: createMemoryHistory(), routes: ["home", "workspaces", "devices", "settings", "agents", "flows", "inbox", "overview", "more"].map((name) => ({ path: name === "home" ? "/" : `/${name}`, name, component: name === "more" ? MoreView : page })).concat([{ path: "/runs/:runRef", name: "run", component: page }, { path: "/workspaces/:workspaceId", name: "project", component: page }, { path: "/sign-in", name: "sign-in", component: page }]) });

describe("the phone bottom bar and More", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    Object.assign(session, { signedIn: true, role: "device", deviceId: "dev_1", terminal: false });
    Api.runs.mockResolvedValue([]);
    Api.workspaces.mockResolvedValue([]);
    Api.approvals.mockResolvedValue([]);
  });
  it("reaches Runs, Projects, Agents, Overview and More; More leads to Devices and Settings", async () => {
    const router = routerFor();
    await router.push("/more");
    const w = mount(App, { global: { plugins: [router] } });
    await flushPromises();
    expect(w.findAll(".tabbar a").map((a) => a.text())).toEqual(["Runs", "Projects", "Agents", "Overview", "More"]);
    expect(w.findAll(".more-list a").map((a) => a.text().split(/\s{2,}|(?<=s)(?=[A-Z])/)[0]!.slice(0, 8))).toEqual(["GitHub I", "Devices", "Settings"]);
    expect(w.find(".tabbar a:last-child").classes()).toContain("router-link-active");
  });
});
