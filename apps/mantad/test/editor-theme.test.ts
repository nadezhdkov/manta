import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TOKENS, ThemeError, editorThemeSettings, parseEditorTheme } from "../src/editor-theme.ts";

const tokens = Object.fromEntries(TOKENS.map((t, i) => [t, `#${(i + 1).toString(16).padStart(2, "0").repeat(3)}`]));
const dark = { scheme: "dark", tokens };

describe("parseEditorTheme", () => {
  it("accepts a theme with every token, normalising case", () => {
    const t = parseEditorTheme({ scheme: "light", tokens: { ...tokens, bg: "#ABCDEF" } });
    expect(t.scheme).toBe("light");
    expect(t.tokens.bg).toBe("#abcdef");
  });

  it("drops tokens it does not know (nothing extra reaches the settings file)", () => {
    const t = parseEditorTheme({ scheme: "dark", tokens: { ...tokens, "editor.background": "#000000", evil: "#111111" } });
    expect(Object.keys(t.tokens).sort()).toEqual([...TOKENS].sort());
  });

  it.each([
    ["not an object", "dark"],
    ["no scheme", { tokens }],
    ["a bad scheme", { scheme: "sepia", tokens }],
    ["no tokens", { scheme: "dark" }],
    ["a missing token", { scheme: "dark", tokens: { ...tokens, bg: undefined } }],
    ["a named colour", { scheme: "dark", tokens: { ...tokens, bg: "red" } }],
    ["a short hex", { scheme: "dark", tokens: { ...tokens, bg: "#fff" } }],
    ["css injection", { scheme: "dark", tokens: { ...tokens, bg: "#000000; x" } }],
    ["a non-string", { scheme: "dark", tokens: { ...tokens, bg: 5 } }],
  ])("refuses %s", (_name, body) => {
    expect(() => parseEditorTheme(body)).toThrow(ThemeError);
  });
});

describe("editorThemeSettings", () => {
  it("picks the built-in base by scheme and paints the workbench and the code from the tokens", () => {
    const s = editorThemeSettings(parseEditorTheme(dark)) as Record<string, any>;
    expect(s["workbench.colorTheme"]).toBe("Default Dark Modern");
    expect(editorThemeSettings(parseEditorTheme({ ...dark, scheme: "light" }))["workbench.colorTheme"]).toBe("Default Light Modern");
    const c = s["workbench.colorCustomizations"];
    expect(c["editor.background"]).toBe(tokens.surface);
    expect(c["sideBar.background"]).toBe(tokens.bg); // the project tree sits on the window colour, the editor on the surface
    expect(c["focusBorder"]).toBe(tokens.accent);
    expect(c["editor.selectionBackground"]).toBe(`${tokens.accent}4d`);
    const rules = s["editor.tokenColorCustomizations"].textMateRules as Array<{ scope: string[]; settings: { foreground: string } }>;
    expect(rules.find((r) => r.scope.includes("keyword"))!.settings.foreground).toBe(tokens["syn-keyword"]);
    expect(rules.find((r) => r.scope.includes("comment"))!.settings).toMatchObject({ foreground: tokens["syn-comment"], fontStyle: "italic" });
  });

  it("only ever writes colours the tokens gave (every value is #rrggbb or #rrggbbaa)", () => {
    const c = editorThemeSettings(parseEditorTheme(dark))["workbench.colorCustomizations"] as Record<string, string>;
    expect(Object.values(c).every((v) => /^#[0-9a-f]{6}([0-9a-f]{2})?$/.test(v))).toBe(true);
  });
});

// Keep the web app's list in step with the daemon's: they are two copies of one contract.
describe("the token list", () => {
  it("is the same list the web app sends", () => {
    const web = readFileSync(join(import.meta.dirname, "../../web/src/themes.ts"), "utf8");
    const listed = [...web.match(/EDITOR_TOKENS = \[([^\]]+)\]/)![1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(listed).toEqual([...TOKENS]);
  });

  it("underlines the active tab in the accent instead of topping it, and keeps every colour a hex value", () => {
    const colors = (editorThemeSettings(parseEditorTheme(dark)) as Record<string, any>)["workbench.colorCustomizations"] as Record<string, string>;
    expect(colors["tab.activeBorder"]).toBe(tokens.accent);
    expect(colors["tab.activeBorderTop"]).toBe("#00000000");
    for (const [name, v] of Object.entries(colors)) expect(v, name).toMatch(/^#[0-9a-f]{6}([0-9a-f]{2})?$/i);
  });
});
