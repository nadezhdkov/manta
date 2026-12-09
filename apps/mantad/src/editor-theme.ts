/**
 * The editor's colours follow the web app's theme. The browser sends the active theme's tokens (themes.css is the one
 * place colours are defined); the daemon checks them and turns them into VS Code settings. They are written to the
 * editor's machine settings, which VS Code watches, so a running editor changes within about a second.
 */

export type EditorTheme = { scheme: "dark" | "light"; tokens: Record<(typeof TOKENS)[number], string> };

export const TOKENS = ["bg", "surface", "raised", "line", "text", "muted", "accent", "accent-deep", "on-accent", "attention", "danger", "ok", "syn-keyword", "syn-string", "syn-fn", "syn-var", "syn-type", "syn-comment"] as const;
const HEX = /^#[0-9a-f]{6}$/i;

export class ThemeError extends Error {}

/** A theme from a request body, or a ThemeError saying what is wrong: only known tokens, only `#rrggbb`. */
export function parseEditorTheme(value: unknown): EditorTheme {
  if (typeof value !== "object" || value === null) throw new ThemeError("theme must be an object");
  const { scheme, tokens } = value as { scheme?: unknown; tokens?: unknown };
  if (scheme !== "dark" && scheme !== "light") throw new ThemeError('theme.scheme must be "dark" or "light"');
  if (typeof tokens !== "object" || tokens === null) throw new ThemeError("theme.tokens must be an object");
  const out: Record<string, string> = {};
  for (const name of TOKENS) {
    const v = (tokens as Record<string, unknown>)[name];
    if (typeof v !== "string" || !HEX.test(v)) throw new ThemeError(`theme.tokens.${name} must be a colour like #1a2b3c`);
    out[name] = v.toLowerCase();
  }
  return { scheme, tokens: out as EditorTheme["tokens"] };
}

/** VS Code settings that paint the workbench and the code with a theme: a built-in base theme, then our colours on top. */
export function editorThemeSettings(theme: EditorTheme): Record<string, unknown> {
  const t = theme.tokens;
  const alpha = (hex: string, a: string) => `${hex}${a}`;
  const colors: Record<string, string> = {
    focusBorder: t.accent, foreground: t.text, descriptionForeground: t.muted, errorForeground: t.danger, "icon.foreground": t.muted,
    "selection.background": alpha(t.accent, "66"), "textLink.foreground": t.accent, "textLink.activeForeground": t.accent,
    "button.background": t.accent, "button.foreground": t["on-accent"], "button.hoverBackground": t["accent-deep"], "button.secondaryBackground": t.raised, "button.secondaryForeground": t.text,
    "badge.background": t.accent, "badge.foreground": t["on-accent"], "progressBar.background": t.accent,
    "titleBar.activeBackground": t.bg, "titleBar.activeForeground": t.text, "titleBar.inactiveBackground": t.bg, "titleBar.inactiveForeground": t.muted, "titleBar.border": t.line,
    "activityBar.background": t.bg, "activityBar.foreground": t.text, "activityBar.inactiveForeground": t.muted, "activityBar.border": t.line, "activityBar.activeBorder": t.accent,
    "activityBarBadge.background": t.accent, "activityBarBadge.foreground": t["on-accent"],
    "sideBar.background": t.bg, "sideBar.foreground": t.text, "sideBar.border": t.line, "sideBarTitle.foreground": t.text,
    "sideBarSectionHeader.background": t.bg, "sideBarSectionHeader.foreground": t.muted, "sideBarSectionHeader.border": t.line,
    "list.activeSelectionBackground": t.raised, "list.activeSelectionForeground": t.text, "list.inactiveSelectionBackground": t.raised, "list.hoverBackground": t.raised, "list.focusOutline": t.accent, "list.highlightForeground": t.accent,
    "editor.background": t.surface, "editor.foreground": t.text, "editorLineNumber.foreground": t.muted, "editorLineNumber.activeForeground": t.text, "editor.lineHighlightBackground": t.raised,
    "editor.selectionBackground": alpha(t.accent, "4d"), "editor.inactiveSelectionBackground": alpha(t.accent, "26"), "editor.findMatchBackground": alpha(t.attention, "66"), "editor.findMatchHighlightBackground": alpha(t.attention, "33"),
    "editorCursor.foreground": t.accent, "editorIndentGuide.background1": t.line, "editorIndentGuide.activeBackground1": t.muted, "editorWhitespace.foreground": t.line,
    "editorGroup.border": t.line, "editorGroupHeader.tabsBackground": t.bg, "editorGroupHeader.tabsBorder": t.line,
    "tab.activeBackground": t.surface, "tab.activeForeground": t.text, "tab.inactiveBackground": t.bg, "tab.inactiveForeground": t.muted, "tab.border": t.line, "tab.hoverBackground": t.raised,
    // The Studio look: the active tab is underlined in the accent (as the Manta tabs are), not topped.
    "tab.activeBorder": t.accent, "tab.unfocusedActiveBorder": t.muted, "tab.activeBorderTop": "#00000000", "tab.unfocusedActiveBorderTop": "#00000000",
    "editorGroupHeader.noTabsBackground": t.bg, "breadcrumb.background": t.surface, "breadcrumb.foreground": t.muted, "breadcrumb.focusForeground": t.text,
    "sash.hoverBorder": t.accent, "toolbar.hoverBackground": t.raised, "toolbar.activeBackground": t.raised, "tree.indentGuidesStroke": t.line,
    "scrollbar.shadow": "#00000000", "widget.shadow": "#00000040", "editorStickyScroll.background": t.surface, "editorOverviewRuler.border": "#00000000",
    "commandCenter.background": t.surface, "commandCenter.border": t.line, "commandCenter.foreground": t.muted,
    "welcomePage.background": t.surface, "welcomePage.tileBackground": t.raised, "walkThrough.embeddedEditorBackground": t.bg,
    "editorLink.activeForeground": t.accent, "textCodeBlock.background": t.bg, "textPreformat.foreground": t["syn-string"],
    "editorWidget.background": t.surface, "editorWidget.border": t.line, "editorSuggestWidget.background": t.surface, "editorSuggestWidget.selectedBackground": t.raised, "editorHoverWidget.background": t.surface, "editorHoverWidget.border": t.line,
    "panel.background": t.surface, "panel.border": t.line, "panelTitle.activeForeground": t.text, "panelTitle.inactiveForeground": t.muted, "panelTitle.activeBorder": t.accent,
    "terminal.background": t.surface, "terminal.foreground": t.text, "terminalCursor.foreground": t.accent,
    "statusBar.background": t.bg, "statusBar.foreground": t.muted, "statusBar.border": t.line, "statusBar.noFolderBackground": t.bg,
    "input.background": t.bg, "input.foreground": t.text, "input.border": t.line, "input.placeholderForeground": t.muted, "inputOption.activeBorder": t.accent,
    "dropdown.background": t.surface, "dropdown.foreground": t.text, "dropdown.border": t.line,
    "quickInput.background": t.surface, "quickInput.foreground": t.text, "quickInputList.focusBackground": t.raised,
    "menu.background": t.surface, "menu.foreground": t.text, "menu.selectionBackground": t.raised, "menu.border": t.line,
    "notifications.background": t.surface, "notifications.foreground": t.text, "notifications.border": t.line,
    "editorError.foreground": t.danger, "editorWarning.foreground": t.attention, "editorInfo.foreground": t.accent,
    "gitDecoration.modifiedResourceForeground": t.attention, "gitDecoration.addedResourceForeground": t.ok, "gitDecoration.untrackedResourceForeground": t.ok, "gitDecoration.deletedResourceForeground": t.danger,
    "scrollbarSlider.background": alpha(t.muted, "33"), "scrollbarSlider.hoverBackground": alpha(t.muted, "55"), "scrollbarSlider.activeBackground": alpha(t.muted, "77"),
  };
  const rule = (scope: string[], foreground: string, fontStyle?: string) => ({ scope, settings: { foreground, ...(fontStyle ? { fontStyle } : {}) } });
  return {
    "workbench.colorTheme": theme.scheme === "dark" ? "Default Dark Modern" : "Default Light Modern",
    "window.autoDetectColorScheme": false,
    "workbench.colorCustomizations": colors,
    "editor.tokenColorCustomizations": {
      textMateRules: [
        rule(["comment", "punctuation.definition.comment"], t["syn-comment"], "italic"),
        rule(["keyword", "keyword.control", "storage", "storage.type", "storage.modifier"], t["syn-keyword"]),
        rule(["string", "string.quoted", "constant.numeric", "constant.language"], t["syn-string"]),
        rule(["entity.name.function", "support.function", "meta.function-call"], t["syn-fn"]),
        rule(["variable", "variable.other", "meta.definition.variable"], t["syn-var"]),
        rule(["entity.name.type", "entity.name.class", "support.type", "support.class"], t["syn-type"]),
      ],
    },
  };
}
