<script setup lang="ts">
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, foldGutter, foldKeymap, indentOnInput } from "@codemirror/language";
import { linter, lintGutter } from "@codemirror/lint";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from "@codemirror/view";
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { changesExtension, setChanges } from "../lib/editor-changes.ts";
import type { ChangeMarks } from "../lib/editor-diff.ts";
import { loadLanguage } from "../lib/editor-lang.ts";
import { outlineOf, type OutlineItem } from "../lib/editor-outline.ts";
import { lspExtensions, lspHandles, toDiagnostics, type LspClient, type LspPlace } from "../lib/editor-lsp.ts";
import { problemsFromDiagnostics, problemsOf, toDiagnostic, type Problem } from "../lib/editor-problems.ts";
import { mantaTheme } from "../lib/editor-theme.ts";

/**
 * Manta's own code editor (CodeMirror 6): one text, one file path (the path picks the language). It keeps a state per path,
 * so going back to a tab keeps its undo history and cursor. The parent owns the text (`modelValue`) and the saving.
 * Written in the app's theme tokens (lib/editor-theme.ts), so a new theme repaints it with nothing to do here.
 */
const props = defineProps<{ modelValue: string; path: string; readonly?: boolean; wrap?: boolean; label?: string; /** Go to a line of this file (a new `n` goes again). */ reveal?: { path: string; line: number; n: number }; /** The language server of this workspace, for TypeScript and JavaScript files; leave out for none. */ lsp?: LspClient; /** Lines to draw as changed; leave out to keep what is drawn (moved along with the text). */ changes?: ChangeMarks }>();
const emit = defineEmits<{ "update:modelValue": [string]; save: []; outline: [OutlineItem[]]; problems: [Problem[]]; goto: [LspPlace]; /** Empty while the server answers; a message when it cannot. */ "lsp-status": [string] }>();

const host = ref<HTMLElement | null>(null);
let view: EditorView | null = null;
const states = new Map<string, EditorState>();
const lang = new Compartment();
const locked = new Compartment();
const wrapping = new Compartment();
/** The text we last put into / got from the editor, to tell a change from outside from our own echo. */
let known = "";
/** The outline is sent a moment after the text or the language settles, not on every key. */
let outlineTimer: ReturnType<typeof setTimeout> | undefined;
const sendOutline = (): void => {
  clearTimeout(outlineTimer);
  outlineTimer = setTimeout(() => view && emit("outline", outlineOf(view.state)), 250);
};

const lockedFor = (ro: boolean | undefined): Extension => [EditorState.readOnly.of(!!ro), EditorView.editable.of(!ro)];
const wrapFor = (on: boolean | undefined): Extension => (on ? EditorView.lineWrapping : []);

const useLsp = (path: string): boolean => !!props.lsp && !props.readonly && lspHandles(path);

function create(path: string, doc: string): EditorState {
  const state = EditorState.create({
    doc,
    extensions: [
      lineNumbers(),
      highlightActiveLineGutter(),
      foldGutter(),
      history(),
      drawSelection(),
      indentOnInput(),
      bracketMatching(),
      closeBrackets(),
      ...(useLsp(path) ? lspExtensions(props.lsp!, path, { goto: (p) => emit("goto", p), failed: (m) => emit("lsp-status", m) }) : [autocompletion()]),
      highlightActiveLine(),
      highlightSelectionMatches(),
      keymap.of([
        { key: "Mod-s", preventDefault: true, run: () => (emit("save"), true) },
        ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, indentWithTab,
      ]),
      EditorView.contentAttributes.of({ "aria-label": props.label ?? "Code editor" }),
      EditorView.updateListener.of((u) => {
        if (!u.docChanged) return;
        known = u.state.doc.toString();
        emit("update:modelValue", known);
        sendOutline();
      }),
      changesExtension,
      lintGutter(),
      linter(async (v) => {
        const text = v.state.doc.toString();
        if (useLsp(path)) {
          try {
            await props.lsp!.sync(path, text);
            const found = toDiagnostics(v.state, await props.lsp!.diagnostics(path));
            emit("lsp-status", "");
            emit("problems", problemsFromDiagnostics(v.state, found));
            return found;
          } catch (e) {
            emit("lsp-status", e instanceof Error ? e.message : "the language server is not available");
          }
        }
        // No server (or it failed): what the grammar alone can say.
        const own = problemsOf(v.state, path);
        emit("problems", own);
        return own.map(toDiagnostic);
      }, { delay: 400 }),
      EditorState.tabSize.of(2),
      mantaTheme,
      lang.of([]),
      locked.of(lockedFor(props.readonly)),
      wrapping.of(wrapFor(props.wrap)),
    ],
  });
  void loadLanguage(path).then((ext) => {
    if (!ext) return;
    if (view && props.path === path) (view.dispatch({ effects: lang.reconfigure(ext) }), sendOutline());
    else if (states.has(path)) states.set(path, states.get(path)!.update({ effects: lang.reconfigure(ext) }).state);
  }, () => {});
  return state;
}

function show(path: string): void {
  if (!view) return;
  const stored = states.get(path);
  // A state kept from before is used only while its text is still the one we are given (a reload from disk starts over).
  const state = stored && stored.doc.toString() === props.modelValue ? stored : create(path, props.modelValue);
  view.setState(state);
  // A kept state may have been made before the lock or the wrapping changed.
  view.dispatch({ effects: [locked.reconfigure(lockedFor(props.readonly)), wrapping.reconfigure(wrapFor(props.wrap)), ...(props.changes ? [setChanges.of(props.changes)] : [])] });
  known = props.modelValue;
  sendOutline();
}

onMounted(() => {
  // The editor lives in a shadow root: the app's policy (`style-src 'self'`) refuses the <style> element CodeMirror adds to a
  // document, but a shadow root takes its styles as a constructable stylesheet, which is allowed. The theme's variables inherit in.
  const shadow = host.value!.attachShadow({ mode: "open" });
  const mount = document.createElement("div");
  mount.style.height = "100%"; // a property set through the CSSOM is allowed; a style attribute is not
  shadow.append(mount);
  view = new EditorView({ parent: mount, root: shadow });
  show(props.path);
  reveal();
});
onBeforeUnmount(() => {
  clearTimeout(outlineTimer);
  view?.destroy();
  view = null;
  states.clear();
});

/** Puts the cursor at the start of a line and scrolls it into view. */
function goto(line: number): void {
  if (!view) return;
  const doc = view.state.doc;
  const at = doc.line(Math.min(Math.max(line, 1), doc.lines)).from;
  view.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: "center" }) });
  view.focus();
}
const reveal = (): void => {
  if (props.reveal && props.reveal.path === props.path) goto(props.reveal.line);
};

let shown = props.path;
watch(() => props.path, (next) => {
  if (!view) return;
  states.set(shown, view.state);
  shown = next;
  show(next);
});
watch(() => props.modelValue, (text) => {
  if (!view || text === known) return;
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
  known = text;
});
watch(() => props.reveal?.n, () => void nextTick(reveal));
watch(() => props.changes, (marks) => marks && view?.dispatch({ effects: setChanges.of(marks) }));
watch(() => props.readonly, (ro) => view?.dispatch({ effects: locked.reconfigure(lockedFor(ro)) }));
watch(() => props.wrap, (on) => view?.dispatch({ effects: wrapping.reconfigure(wrapFor(on)) }));

defineExpose({ focus: () => view?.focus() });
</script>

<template>
  <div ref="host" class="code-editor"></div>
</template>
