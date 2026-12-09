// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it } from "vitest";
import SettingsView from "../src/views/SettingsView.vue";
import { THEMES, applyTheme, resolveTheme, setTheme, startThemes, stored, theme } from "../src/themes.ts";

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
  theme.choice = "system";
});

describe("themes", () => {
  it("offers the five themes, each with a name and a scheme", () => {
    expect(THEMES.map((t) => t.id)).toEqual(["manta-dark", "manta-light", "everest", "autumn", "tokyo-purple"]);
    expect(THEMES.every((t) => t.name && (t.scheme === "dark" || t.scheme === "light"))).toBe(true);
  });

  it("follows the device for 'system' and ignores it for a named theme", () => {
    expect(resolveTheme("system", true)).toBe("manta-dark");
    expect(resolveTheme("system", false)).toBe("manta-light");
    expect(resolveTheme("everest", true)).toBe("everest");
  });

  it("puts the chosen theme on the page and remembers it", () => {
    setTheme("tokyo-purple");
    expect(document.documentElement.dataset.theme).toBe("tokyo-purple");
    expect(localStorage.getItem("manta.theme")).toBe("tokyo-purple");
    expect(stored()).toBe("tokyo-purple");
  });

  it("forgets the saved choice when going back to 'system'", () => {
    setTheme("autumn");
    setTheme("system");
    expect(localStorage.getItem("manta.theme")).toBeNull();
    expect(["manta-dark", "manta-light"]).toContain(document.documentElement.dataset.theme);
  });

  it("falls back to 'system' for a saved value it does not know", () => {
    localStorage.setItem("manta.theme", "<script>");
    expect(stored()).toBe("system");
    startThemes();
    expect(theme.choice).toBe("system");
    expect(["manta-dark", "manta-light"]).toContain(document.documentElement.dataset.theme);
  });

  it("applies a theme without touching storage", () => {
    applyTheme("everest");
    expect(document.documentElement.dataset.theme).toBe("everest");
    expect(localStorage.getItem("manta.theme")).toBeNull();
  });
});

describe("the settings screen", () => {
  it("lists every theme as a radio, marks the current one and switches on choosing", async () => {
    const w = mount(SettingsView);
    const radios = w.findAll('input[type="radio"]');
    expect(radios).toHaveLength(THEMES.length + 1); // + "System"
    expect(w.find("input:checked").element.getAttribute("value")).toBe("system");
    await radios.find((r) => r.attributes("value") === "everest")!.setValue(true);
    expect(document.documentElement.dataset.theme).toBe("everest");
    expect(w.find("input:checked").element.getAttribute("value")).toBe("everest");
    expect(w.text()).toContain("selected");
    // Each card previews its own theme through data-theme, never through inline style (the CSP forbids it).
    expect(w.findAll(".theme-preview").map((p) => p.attributes("data-theme"))).toContain("tokyo-purple");
    expect(w.html()).not.toContain("style=");
  });
});

describe("editorTheme", () => {
  it("names the active theme's scheme and every token the daemon needs", async () => {
    const { editorTheme } = await import("../src/themes.ts");
    setTheme("tokyo-purple");
    document.documentElement.style.setProperty("--accent", "#bb9af7"); // happy-dom does not load themes.css; the page's tokens are read from CSS
    const t = editorTheme();
    expect(t.scheme).toBe("dark");
    expect(t.tokens.accent).toBe("#bb9af7");
    expect(Object.keys(t.tokens)).toHaveLength(18);
    setTheme("everest");
    expect(editorTheme().scheme).toBe("light");
    document.documentElement.style.removeProperty("--accent");
  });
});
