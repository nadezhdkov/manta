import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * An IntelliJ-like feel for the embedded VS Code: tool windows, quiet editor chrome, auto-save, and IntelliJ's shortcuts
 * where a browser lets a page have them. It is a tiny VS Code extension of our own (a manifest, no code, nothing
 * downloaded) written into the editor's extensions folder, because that is the one place a server can put keybindings
 * and defaults for a *web* VS Code. Its settings are only defaults: whatever the user sets in the editor wins.
 */

export const KEYMAP_VERSION = "1.0.0";
const PREFIX = "manta.intellij-";
export const KEYMAP_DIR = `${PREFIX}${KEYMAP_VERSION}`;
export type Keymap = "intellij" | "vscode";

/** Browser-reserved keys (Ctrl+N, Ctrl+T, Ctrl+W, Ctrl+Shift+N...) are not used: a page cannot have them. */
export const INTELLIJ_SETTINGS = {
  "editor.minimap.enabled": false,
  "editor.stickyScroll.enabled": true,
  "editor.smoothScrolling": true,
  "editor.cursorSmoothCaretAnimation": "on",
  "editor.fontSize": 13,
  "editor.lineHeight": 1.6,
  "editor.fontFamily": "'JetBrains Mono', Menlo, Consolas, 'DejaVu Sans Mono', monospace",
  "editor.fontLigatures": true,
  "editor.guides.bracketPairs": "active",
  "editor.padding.top": 8,
  "editor.inlayHints.enabled": "on",
  "breadcrumbs.enabled": true,
  "workbench.iconTheme": "vs-seti",
  "workbench.tree.indent": 16,
  "workbench.tree.renderIndentGuides": "always",
  "workbench.list.smoothScrolling": true,
  "workbench.editor.enablePreview": false,
  "workbench.editor.highlightModifiedTabs": true,
  "workbench.sideBar.location": "left",
  "workbench.panel.defaultLocation": "bottom",
  "workbench.layoutControl.enabled": false,
  "window.commandCenter": false,
  "window.menuBarVisibility": "compact",
  "explorer.autoReveal": true,
  "explorer.compactFolders": true,
  "files.autoSave": "afterDelay",
  "files.autoSaveDelay": 1000,
  "terminal.integrated.defaultLocation": "view",
  "terminal.integrated.fontSize": 13,
} as const;

const k = (key: string, command: string, when = "editorTextFocus && !editorReadonly") => ({ key, command, when });
const any = (key: string, command: string) => ({ key, command });

export const INTELLIJ_KEYBINDINGS = [
  k("ctrl+d", "editor.action.copyLinesDownAction"), // duplicate line
  k("ctrl+y", "editor.action.deleteLines"), // delete line
  k("alt+j", "editor.action.addSelectionToNextFindMatch"),
  k("ctrl+alt+shift+j", "editor.action.selectHighlights"),
  k("alt+shift+up", "editor.action.moveLinesUpAction"),
  k("alt+shift+down", "editor.action.moveLinesDownAction"),
  k("ctrl+alt+l", "editor.action.formatDocument"),
  k("ctrl+alt+o", "editor.action.organizeImports"),
  k("shift+f6", "editor.action.rename"),
  k("alt+enter", "editor.action.quickFix"),
  k("ctrl+r", "editor.action.startFindReplace", "editorFocus"),
  k("ctrl+shift+/", "editor.action.blockComment"),
  k("ctrl+b", "editor.action.revealDefinition", "editorHasDefinitionProvider && editorTextFocus"),
  k("ctrl+alt+b", "editor.action.goToImplementation", "editorHasImplementationProvider && editorTextFocus"),
  k("alt+f7", "editor.action.referenceSearch.trigger", "editorHasReferenceProvider && editorTextFocus"),
  k("f2", "editor.action.marker.next", "editorFocus"), // next problem
  k("shift+f2", "editor.action.marker.prev", "editorFocus"),
  any("ctrl+e", "workbench.action.quickOpen"), // recent files
  any("ctrl+shift+a", "workbench.action.showCommands"), // find action
  any("ctrl+f12", "workbench.action.gotoSymbol"), // file structure
  any("ctrl+alt+shift+n", "workbench.action.showAllSymbols"),
  any("ctrl+shift+r", "workbench.action.replaceInFiles"),
  any("ctrl+alt+left", "workbench.action.navigateBack"),
  any("ctrl+alt+right", "workbench.action.navigateForward"),
  any("alt+1", "workbench.view.explorer"), // Project tool window
  any("alt+9", "workbench.view.scm"), // Git tool window
  any("alt+f12", "workbench.action.terminal.toggleTerminal"),
];

/** The extension's manifest: IntelliJ's defaults as configuration defaults, its shortcuts as keybindings. */
export function keymapManifest() {
  return {
    name: "intellij",
    publisher: "manta",
    displayName: "Manta: IntelliJ feel",
    description: "IntelliJ-like defaults and shortcuts, written by Manta. Set MANTA_EDITOR_KEYMAP=vscode to turn it off.",
    version: KEYMAP_VERSION,
    engines: { vscode: "^1.80.0" },
    categories: ["Keymaps"],
    contributes: { configurationDefaults: INTELLIJ_SETTINGS, keybindings: INTELLIJ_KEYBINDINGS },
  };
}

/**
 * Makes the extensions folder match the choice: our extension present (and any older version gone) for "intellij",
 * absent for "vscode". It only touches folders that start with `manta.intellij-`. A running editor keeps what it loaded;
 * the next one started uses the new state.
 */
export function syncKeymap(extensionsDir: string, keymap: Keymap): void {
  mkdirSync(extensionsDir, { recursive: true, mode: 0o700 });
  for (const entry of readdirSync(extensionsDir)) {
    if (entry.startsWith(PREFIX) && (keymap === "vscode" || entry !== KEYMAP_DIR)) rmSync(join(extensionsDir, entry), { recursive: true, force: true });
  }
  if (keymap === "vscode") return;
  const dir = join(extensionsDir, KEYMAP_DIR);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, "package.json");
  const text = `${JSON.stringify(keymapManifest(), null, 2)}\n`;
  if (!existsSync(file) || readFileSync(file, "utf8") !== text) writeFileSync(file, text, { mode: 0o600 });
}
