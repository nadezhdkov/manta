import { autocompletion, type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import type { Diagnostic } from "@codemirror/lint";
import type { EditorState, Extension } from "@codemirror/state";
import { EditorView, hoverTooltip, keymap } from "@codemirror/view";

/** What the editor asks of the language server. The daemon owns the server; this is its typed doorway (see `makeLspClient`). */
export type LspDiag = { line: number; character: number; endLine: number; endCharacter: number; severity: "error" | "warning" | "info" | "hint"; message: string; code?: string };
export type LspItem = { label: string; detail?: string; kind?: string; insert: string };
export type LspPlace = { path: string; line: number; character: number };
export type LspClient = {
  /** Makes the server's copy of the file the same as `text` (opens it the first time). */
  sync(path: string, text: string): Promise<void>;
  diagnostics(path: string): Promise<LspDiag[]>;
  hover(path: string, line: number, character: number): Promise<string | null>;
  completion(path: string, line: number, character: number): Promise<LspItem[]>;
  definition(path: string, line: number, character: number): Promise<LspPlace[]>;
  close(path: string): void;
};

/** The two calls this needs from the API client; a test passes a stand-in. */
export type LspApi = (workspaceId: string, body: { op: string; path: string; text?: string; line?: number; character?: number }) => Promise<unknown>;

/** Files the server understands, by name (the daemon checks again). */
export const lspHandles = (path: string): boolean => /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i.test(path);

/**
 * A client for one workspace. The calls for one file run one after another (a change must reach the server before the
 * question about it), and the text last sent is remembered so an unchanged file is not sent again.
 */
export function makeLspClient(call: LspApi, workspaceId: string): LspClient {
  const sent = new Map<string, string>();
  const queue = new Map<string, Promise<unknown>>();
  const serial = <T>(path: string, fn: () => Promise<T>): Promise<T> => {
    const run = (queue.get(path) ?? Promise.resolve()).catch(() => {}).then(fn);
    queue.set(path, run);
    return run;
  };
  return {
    sync: (path, text) =>
      serial(path, async () => {
        if (sent.get(path) === text) return;
        await call(workspaceId, { op: sent.has(path) ? "change" : "open", path, text });
        sent.set(path, text);
      }),
    diagnostics: (path) => serial(path, async () => ((await call(workspaceId, { op: "diagnostics", path })) as { items: LspDiag[] }).items),
    hover: (path, line, character) => serial(path, async () => ((await call(workspaceId, { op: "hover", path, line, character })) as { text: string | null }).text),
    completion: (path, line, character) => serial(path, async () => ((await call(workspaceId, { op: "completion", path, line, character })) as { items: LspItem[] }).items),
    definition: (path, line, character) => serial(path, async () => ((await call(workspaceId, { op: "definition", path, line, character })) as { places: LspPlace[] }).places),
    close: (path) => {
      if (!sent.delete(path)) return;
      void serial(path, () => call(workspaceId, { op: "close", path })).catch(() => {});
    },
  };
}

const posOf = (state: EditorState, offset: number): { line: number; character: number } => {
  const l = state.doc.lineAt(offset);
  return { line: l.number - 1, character: offset - l.from };
};
const offsetOf = (state: EditorState, line: number, character: number): number => {
  const l = state.doc.line(Math.min(Math.max(line + 1, 1), state.doc.lines));
  return Math.min(l.from + Math.max(character, 0), l.to);
};

/** The server's diagnostics as the editor's, placed in the text it was sent (a range the text no longer has is clamped). */
export function toDiagnostics(state: EditorState, list: LspDiag[]): Diagnostic[] {
  return list.map((d) => {
    const from = offsetOf(state, d.line, d.character);
    const to = Math.max(offsetOf(state, d.endLine, d.endCharacter), Math.min(from + 1, state.doc.length));
    return { from, to, severity: d.severity === "hint" ? "info" : d.severity, message: d.message, source: "typescript" };
  });
}

/** What the server says in markdown, as the plain text a tooltip can show: code fences become their contents. */
export function plainHover(text: string): string {
  return text.replace(/```[a-z]*\n?/gi, "").replace(/\n{3,}/g, "\n\n").trim();
}

/** Completion, hover (text only, never HTML) and go-to-definition (F12, Ctrl/Cmd-click) from the server, for one file. */
export function lspExtensions(client: LspClient, path: string, handlers: { goto: (place: LspPlace) => void; failed: (message: string) => void }): Extension[] {
  const fail = (e: unknown) => handlers.failed(e instanceof Error ? e.message : "the language server is not available");
  const source = async (ctx: CompletionContext): Promise<CompletionResult | null> => {
    const word = ctx.matchBefore(/[\w$]*/);
    if (!word || (word.from === word.to && !ctx.explicit)) return null;
    try {
      await client.sync(path, ctx.state.doc.toString());
      const p = posOf(ctx.state, ctx.pos);
      const items = await client.completion(path, p.line, p.character);
      if (ctx.aborted) return null;
      const options: Completion[] = items.map((i) => ({ label: i.label, ...(i.detail ? { detail: i.detail } : {}), ...(i.kind ? { type: i.kind } : {}), apply: i.insert }));
      return { from: word.from, options, validFor: /^[\w$]*$/ };
    } catch (e) {
      fail(e);
      return null;
    }
  };
  const definitionAt = async (view: EditorView, offset: number): Promise<boolean> => {
    try {
      await client.sync(path, view.state.doc.toString());
      const p = posOf(view.state, offset);
      const places = await client.definition(path, p.line, p.character);
      if (!places.length) return false;
      handlers.goto(places[0]!);
      return true;
    } catch (e) {
      fail(e);
      return false;
    }
  };
  return [
    autocompletion({ override: [source] }),
    hoverTooltip(async (view, offset) => {
      try {
        await client.sync(path, view.state.doc.toString());
        const p = posOf(view.state, offset);
        const text = await client.hover(path, p.line, p.character);
        if (!text) return null;
        const word = view.state.wordAt(offset);
        return {
          pos: word?.from ?? offset, end: word?.to ?? offset, above: true,
          create: () => {
            const dom = document.createElement("div");
            dom.className = "cm-lsp-hover";
            dom.textContent = plainHover(text); // text, never markup: what the server says is data
            return { dom };
          },
        };
      } catch (e) {
        fail(e);
        return null;
      }
    }, { hoverTime: 350 }),
    keymap.of([{ key: "F12", run: (view) => (void definitionAt(view, view.state.selection.main.head), true) }]),
    EditorView.domEventHandlers({
      mousedown: (e, view) => {
        if (!(e.ctrlKey || e.metaKey) || e.button !== 0) return false;
        const offset = view.posAtCoords({ x: e.clientX, y: e.clientY });
        if (offset === null) return false;
        e.preventDefault();
        void definitionAt(view, offset);
        return true;
      },
    }),
  ];
}
