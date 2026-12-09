// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { tokenStore } from "../src/api/client.ts";
import { inDesktopApp } from "../src/desktop.ts";
import { install, promptInstall, watchInstall } from "../src/install.ts";

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  install.available = false;
  install.standalone = false;
  install.iosManual = false;
});

describe("where the token lives", () => {
  it("keeps the owner's in this tab only", () => {
    tokenStore.set("owner-token-abcdefghijklmnopqrstuvwxyz0123456789");
    expect(sessionStorage.getItem("manta.token")).not.toBeNull();
    expect(localStorage.getItem("manta.token")).toBeNull();
  });

  it("keeps a paired phone's in this browser, so an installed app keeps it across launches", () => {
    tokenStore.set(`mdt_${"a".repeat(64)}`);
    expect(localStorage.getItem("manta.token")).toBe(`mdt_${"a".repeat(64)}`);
    expect(sessionStorage.getItem("manta.token")).toBeNull();
    expect(tokenStore.get()).toBe(`mdt_${"a".repeat(64)}`);
  });

  it("replaces one kind with the other, and clears both", () => {
    tokenStore.set(`mdt_${"a".repeat(64)}`);
    tokenStore.set("owner-token");
    expect(localStorage.getItem("manta.token")).toBeNull();
    expect(tokenStore.get()).toBe("owner-token");
    tokenStore.clear();
    expect(tokenStore.get()).toBeNull();
  });
});

describe("installing", () => {
  it("offers the install only after the browser says it can, and opens the prompt on a tap", async () => {
    watchInstall(window);
    expect(install.available).toBe(false);
    const prompt = vi.fn(async () => {});
    const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), { prompt, userChoice: Promise.resolve({ outcome: "accepted" }) });
    window.dispatchEvent(event);
    expect(install.available).toBe(true);
    expect(event.defaultPrevented).toBe(true); // we show our own button instead of the browser's banner
    await promptInstall();
    expect(prompt).toHaveBeenCalledOnce();
    expect(install.available).toBe(false);
    await promptInstall(); // asked once only
    expect(prompt).toHaveBeenCalledOnce();
  });

  it("counts Manta's own desktop window as installed (no install prompt inside it)", () => {
    (window as Window & { __MANTA_DESKTOP__?: boolean }).__MANTA_DESKTOP__ = true;
    try {
      watchInstall(window);
      expect(inDesktopApp(window)).toBe(true);
      expect(install.standalone).toBe(true);
    } finally {
      delete (window as Window & { __MANTA_DESKTOP__?: boolean }).__MANTA_DESKTOP__;
    }
    expect(inDesktopApp(window)).toBe(false);
  });

  it("does not offer itself once installed", () => {
    watchInstall(window);
    window.dispatchEvent(Object.assign(new Event("beforeinstallprompt", { cancelable: true }), { prompt: vi.fn(), userChoice: Promise.resolve({ outcome: "accepted" }) }));
    window.dispatchEvent(new Event("appinstalled"));
    expect(install.available).toBe(false);
    expect(install.standalone).toBe(true);
  });
});
