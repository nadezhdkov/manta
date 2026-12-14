// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const Api = vi.hoisted(() => ({ pushInfo: vi.fn(), pushPut: vi.fn(), pushDelete: vi.fn() }));
vi.mock("../src/api/client.ts", async (original) => ({ ...(await original<typeof import("../src/api/client.ts")>()), Api }));

import { keyBytes, pushSupport } from "../src/push.ts";
import { session } from "../src/state.ts";
import SettingsView from "../src/views/SettingsView.vue";

beforeEach(() => {
  vi.resetAllMocks();
  session.role = "device";
});

describe("push helpers", () => {
  it("turns the daemon's base64url key into bytes", () => {
    const bytes = keyBytes("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4");
    expect(bytes).toHaveLength(65);
    expect(bytes[0]).toBe(4);
  });
  it("says the page cannot do push without a secure context and the Push API (happy-dom has neither)", () => {
    expect(["insecure", "unsupported"]).toContain(pushSupport());
  });
});

describe("Settings notifications", () => {
  it("the owner's computer is told notifications are set up on each phone", async () => {
    session.role = "owner";
    Api.pushInfo.mockResolvedValue({ https: true, public_key: "k", subscribed: false });
    const w = mount(SettingsView);
    await flushPromises();
    expect(w.find(".notify").text()).toContain("set up on each paired phone");
    expect(w.find(".notify input").exists()).toBe(false);
  });
  it("a phone on plain HTTP is told why there is no switch", async () => {
    Api.pushInfo.mockResolvedValue({ https: false, public_key: null, subscribed: false });
    const w = mount(SettingsView);
    await flushPromises();
    expect(w.find(".notify").text()).toContain("HTTPS");
    expect(w.find('.notify input[type="checkbox"]').exists()).toBe(false);
  });
});

describe("the Notify switch", () => {
  const stubPush = (permission: "granted" | "denied") => {
    Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
    Object.defineProperty(navigator, "serviceWorker", { value: { getRegistration: async () => undefined, register: async () => ({}), ready: Promise.resolve({}) }, configurable: true });
    vi.stubGlobal("PushManager", class {});
    vi.stubGlobal("Notification", { requestPermission: async () => permission });
  };
  it("goes back to off, with the reason, when the person refuses the browser's question", async () => {
    stubPush("denied");
    Api.pushInfo.mockResolvedValue({ https: true, public_key: "k", subscribed: false });
    const w = mount(SettingsView, { attachTo: document.body });
    await flushPromises();
    const box = w.find('.notify input[type="checkbox"]');
    const el = box.element as HTMLInputElement;
    el.checked = true; // what a tap does, before anything is answered
    await box.trigger("change");
    await flushPromises();
    expect(el.checked).toBe(false);
    expect(w.find(".notify").text()).toContain("blocked for this site");
    expect(Api.pushPut).not.toHaveBeenCalled();
    w.unmount();
    vi.unstubAllGlobals();
  });
});

describe("the service worker file", () => {
  const sw = readFileSync(join(process.cwd(), "public/sw.js"), "utf8");
  it("never caches the API or the editor, and opens only links inside the app", () => {
    expect(sw).toContain('path.startsWith("/api/")');
    expect(sw).toContain('path.startsWith("/code/")');
    expect(sw).toMatch(/m\.url\.startsWith\("\/"\) && !m\.url\.startsWith\("\/\/"\)/);
    expect(sw).not.toMatch(/eval\(|importScripts|innerHTML/);
  });
});
