import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { INTELLIJ_KEYBINDINGS, INTELLIJ_SETTINGS, KEYMAP_DIR, keymapManifest, syncKeymap } from "../src/editor-keymap.ts";

const dir = () => mkdtempSync(join(tmpdir(), "mantad-keymap-"));

describe("the IntelliJ keymap extension", () => {
  it("is a valid VS Code extension manifest of our own, with no code to run", () => {
    const m = keymapManifest();
    expect(m).toMatchObject({ publisher: "manta", name: "intellij", engines: { vscode: expect.stringMatching(/^\^1\./) } });
    expect(KEYMAP_DIR).toBe(`manta.intellij-${m.version}`);
    expect(m).not.toHaveProperty("main"); // nothing is executed: a manifest only
    expect(m).not.toHaveProperty("activationEvents");
    expect(Object.keys(m.contributes).sort()).toEqual(["configurationDefaults", "keybindings"]);
  });

  it("binds only shortcuts a browser page can have, once each", () => {
    const reserved = ["ctrl+n", "ctrl+t", "ctrl+w", "ctrl+shift+n", "ctrl+shift+t", "ctrl+shift+w", "ctrl+tab", "ctrl+shift+tab", "alt+f4", "ctrl+q"];
    const keys = INTELLIJ_KEYBINDINGS.map((b) => b.key);
    expect(keys.filter((k) => reserved.includes(k))).toEqual([]);
    const pairs = INTELLIJ_KEYBINDINGS.map((b) => `${b.key}|${"when" in b ? b.when : ""}`);
    expect(new Set(pairs).size).toBe(pairs.length);
    expect(INTELLIJ_KEYBINDINGS.every((b) => /^[a-z0-9+/]+$/.test(b.key) && /^[A-Za-z]+(\.[A-Za-z]+)+$/.test(b.command))).toBe(true);
    // The famous ones are there.
    expect(INTELLIJ_KEYBINDINGS.find((b) => b.key === "ctrl+d")?.command).toBe("editor.action.copyLinesDownAction");
    expect(INTELLIJ_KEYBINDINGS.find((b) => b.key === "shift+f6")?.command).toBe("editor.action.rename");
  });

  it("keeps the files the agent writes safe: auto-save is on, so what a person types reaches the same files soon", () => {
    expect(INTELLIJ_SETTINGS["files.autoSave"]).toBe("afterDelay");
    expect(INTELLIJ_SETTINGS["window.commandCenter"]).toBe(false);
  });
});

describe("syncKeymap", () => {
  it("writes the extension, and rewrites nothing when it is already right", () => {
    const d = dir();
    syncKeymap(d, "intellij");
    const file = join(d, KEYMAP_DIR, "package.json");
    expect(JSON.parse(readFileSync(file, "utf8")).contributes.keybindings.length).toBe(INTELLIJ_KEYBINDINGS.length);
    const before = readFileSync(file, "utf8");
    writeFileSync(file, before); // same text
    syncKeymap(d, "intellij");
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("repairs an edited manifest and removes an older version, and touches nothing else", () => {
    const d = dir();
    mkdirSync(join(d, "manta.intellij-0.9.0"));
    mkdirSync(join(d, "someone.theirs-1.0.0"));
    writeFileSync(join(d, "someone.theirs-1.0.0", "package.json"), "{}");
    syncKeymap(d, "intellij");
    writeFileSync(join(d, KEYMAP_DIR, "package.json"), "{}");
    syncKeymap(d, "intellij");
    expect(existsSync(join(d, "manta.intellij-0.9.0"))).toBe(false);
    expect(JSON.parse(readFileSync(join(d, KEYMAP_DIR, "package.json"), "utf8")).publisher).toBe("manta");
    expect(readFileSync(join(d, "someone.theirs-1.0.0", "package.json"), "utf8")).toBe("{}");
  });

  it("removes it for the plain VS Code choice", () => {
    const d = dir();
    syncKeymap(d, "intellij");
    syncKeymap(d, "vscode");
    expect(existsSync(join(d, KEYMAP_DIR))).toBe(false);
    syncKeymap(d, "vscode"); // and again: no error
  });
});
