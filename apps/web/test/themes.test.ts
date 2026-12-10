// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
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
  it("offers the eleven themes, Studio first, each with a name and a scheme", () => {
    expect(THEMES.map((t) => t.id)).toEqual(["studio-dark", "studio-light", "manta-dark", "manta-light", "glass", "acrylic", "terminal-grid", "everest", "autumn", "tokyo-purple", "obsidian"]);
    expect(THEMES.every((t) => t.name && (t.scheme === "dark" || t.scheme === "light"))).toBe(true);
  });

  it("follows the device for 'system' and ignores it for a named theme", () => {
    expect(resolveTheme("system", true)).toBe("studio-dark");
    expect(resolveTheme("system", false)).toBe("studio-light");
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
    expect(["studio-dark", "studio-light"]).toContain(document.documentElement.dataset.theme);
  });

  it("falls back to 'system' for a saved value it does not know", () => {
    localStorage.setItem("manta.theme", "<script>");
    expect(stored()).toBe("system");
    startThemes();
    expect(theme.choice).toBe("system");
    expect(["studio-dark", "studio-light"]).toContain(document.documentElement.dataset.theme);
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

describe("themes.css", () => {
  const css = readFileSync(join(process.cwd(), "src/styles/themes.css"), "utf8");
  const TOKENS = ["bg", "surface", "raised", "line", "text", "muted", "accent", "accent-deep", "on-accent", "attention", "danger", "ok", "signal", "syn-keyword", "syn-string", "syn-fn", "syn-var", "syn-type", "syn-comment", "shadow"];
  const block = (id: string) => css.match(new RegExp(`\\[data-theme="${id}"\\] \\{([^}]*)\\}`))?.[1] ?? "";
  const hex = (b: string, name: string) => b.match(new RegExp(`--${name}: (#[0-9a-f]{6});`, "i"))?.[1];
  const lum = (h: string) => {
    const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
  };
  const ratio = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

  /** Known, kept on purpose: Manta Light keeps the brand sheet's #0d9488 (3.7:1 on white) and Autumn the owner's maple (4.46:1). */
  const ACCENT_BELOW_AA = new Set(["manta-light", "autumn"]);

  it("defines every token for every theme (colours as #rrggbb, which the editor needs)", () => {
    for (const t of THEMES) {
      const b = block(t.id);
      expect(b, t.id).not.toBe("");
      for (const name of TOKENS) expect(b, `${t.id} --${name}`).toContain(`--${name}:`);
      for (const name of TOKENS.filter((n) => n !== "shadow")) expect(hex(b, name), `${t.id} --${name}`).toBeTruthy();
    }
  });

  it("keeps text and the accent readable (4.5:1) on bg and surface in every theme", () => {
    for (const t of THEMES) {
      const b = block(t.id);
      for (const ground of ["bg", "surface"]) {
        expect(ratio(hex(b, "text")!, hex(b, ground)!), `${t.id} text on ${ground}`).toBeGreaterThanOrEqual(4.5);
        expect(ratio(hex(b, "muted")!, hex(b, ground)!), `${t.id} muted on ${ground}`).toBeGreaterThanOrEqual(4.5);
      }
      if (!ACCENT_BELOW_AA.has(t.id)) expect(ratio(hex(b, "accent")!, hex(b, "surface")!), `${t.id} accent on surface`).toBeGreaterThanOrEqual(4.5);
      if (!ACCENT_BELOW_AA.has(t.id)) expect(ratio(hex(b, "on-accent")!, hex(b, "accent")!), `${t.id} on-accent on accent`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("makes Studio Dark the default and keeps glass opaque for people who ask for less transparency", () => {
    expect(css).toContain(':root, [data-theme="studio-dark"]');
    expect(css).toMatch(/prefers-reduced-transparency: reduce[\s\S]*backdrop-filter: none/);
  });
});
