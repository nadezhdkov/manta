import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";

/**
 * The editor's look, written in the app's own tokens (`--surface`, `--text`, `--syn-*`, ...): a new theme in Settings repaints
 * it with no code, because the browser resolves the variables. (The VS Code editor needs a generated theme; this one does not.)
 */
export const mantaTheme: Extension = [
  EditorView.theme({
    "&": { color: "var(--text)", backgroundColor: "var(--surface)", height: "100%", fontSize: "13px" },
    ".cm-scroller": { fontFamily: "var(--mono, 'JetBrains Mono Variable', ui-monospace, monospace)", lineHeight: "1.55", fontVariantLigatures: "none" },
    // CodeMirror sets the tab width in a style attribute, which the app's policy refuses: say it here as well.
    ".cm-content": { caretColor: "var(--accent)", tabSize: "2" },
    ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--accent)" },
    "&.cm-focused": { outline: "none" },
    ".cm-gutters": { backgroundColor: "var(--surface)", color: "var(--muted)", border: "none" },
    ".cm-activeLine": { backgroundColor: "var(--raised)" },
    ".cm-activeLineGutter": { backgroundColor: "var(--raised)", color: "var(--text)" },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": { backgroundColor: "var(--raised)" },
    ".cm-selectionMatch": { backgroundColor: "var(--raised)" },
    ".cm-matchingBracket, .cm-nonmatchingBracket": { outline: "1px solid var(--accent)", backgroundColor: "transparent" },
    ".cm-searchMatch": { backgroundColor: "var(--raised)", outline: "1px solid var(--attention)" },
    ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "var(--raised)", outline: "1px solid var(--accent)" },
    // Problems: the squiggle and the gutter dot in the theme's danger colour; the tooltip like the other floating panels.
    ".cm-lintRange-error": { backgroundImage: "none", textDecoration: "underline wavy var(--danger)", textUnderlineOffset: "2px" },
    ".cm-lintRange-warning": { backgroundImage: "none", textDecoration: "underline wavy var(--attention)", textUnderlineOffset: "2px" },
    ".cm-lsp-hover": { padding: "4px 8px", whiteSpace: "pre-wrap", maxWidth: "36rem", fontFamily: "var(--mono, ui-monospace, monospace)", fontSize: "12px" },
    ".cm-diagnostic": { padding: "3px 6px" },
    ".cm-panels": { backgroundColor: "var(--surface)", color: "var(--text)", borderColor: "var(--line)" },
    ".cm-panels-bottom": { borderTop: "1px solid var(--line)" },
    ".cm-panels-top": { borderBottom: "1px solid var(--line)" },
    // The search panel: CodeMirror's own look is a light grey; this puts it in the theme.
    ".cm-panel.cm-search": { padding: "6px 28px 6px 8px", fontSize: "12px" },
    ".cm-panel.cm-search input, .cm-panel.cm-search button, .cm-panel.cm-search label": { font: "inherit", minHeight: "0", color: "var(--text)" },
    ".cm-panel.cm-search input.cm-textfield": { backgroundColor: "var(--bg)", border: "1px solid var(--line)", borderRadius: "6px", padding: "3px 8px", margin: "2px 4px 2px 0" },
    ".cm-panel.cm-search input.cm-textfield:focus": { outline: "1px solid var(--accent)", borderColor: "var(--accent)" },
    ".cm-panel.cm-search button.cm-button": { backgroundColor: "var(--raised)", backgroundImage: "none", border: "1px solid var(--line)", borderRadius: "6px", padding: "3px 10px", margin: "2px 4px 2px 0", cursor: "pointer" },
    ".cm-panel.cm-search button.cm-button:hover": { borderColor: "var(--accent)" },
    ".cm-panel.cm-search [name=close]": { color: "var(--muted)", backgroundColor: "transparent", border: "0" },
    ".cm-panel.cm-search label": { color: "var(--muted)", margin: "0 8px 0 2px" },
    ".cm-tooltip": { backgroundColor: "var(--raised)", border: "1px solid var(--line)", color: "var(--text)", borderRadius: "var(--radius)" },
    ".cm-tooltip-autocomplete ul li[aria-selected]": { backgroundColor: "var(--accent)", color: "var(--on-accent)" },
  }),
  syntaxHighlighting(
    HighlightStyle.define([
      { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword, t.definitionKeyword], color: "var(--syn-keyword)" },
      { tag: [t.string, t.number, t.bool, t.null, t.regexp, t.escape], color: "var(--syn-string)" },
      { tag: [t.function(t.variableName), t.function(t.propertyName), t.labelName], color: "var(--syn-fn)" },
      { tag: [t.typeName, t.className, t.namespace, t.tagName, t.angleBracket], color: "var(--syn-type)" },
      { tag: [t.variableName, t.propertyName, t.attributeName, t.name], color: "var(--syn-var)" },
      { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: "var(--syn-comment)", fontStyle: "italic" },
      { tag: [t.heading, t.strong], fontWeight: "bold" },
      { tag: t.emphasis, fontStyle: "italic" },
      { tag: t.link, color: "var(--accent)", textDecoration: "underline" },
      { tag: t.invalid, color: "var(--danger)" },
    ]),
  ),
];
