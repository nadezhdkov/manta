import { syntaxTree } from "@codemirror/language";
import type { Diagnostic } from "@codemirror/lint";
import type { EditorState } from "@codemirror/state";
import { languageOf } from "./editor-lang.ts";

/** One thing wrong in the open file: where, how bad, and what. */
export type Problem = { from: number; to: number; line: number; col: number; severity: "error" | "warning"; message: string };

const MAX_PROBLEMS = 100;

/**
 * What can be said about a file from the editor alone, with no language server: JSON that does not parse (with the parser's own
 * message) and, for every other language, the places where its grammar could not read the text. The first is exact; the second is
 * "syntax error here", never a type error or a lint rule: those need a language server (docs/decisions/0013-own-code-editor.md, E5).
 */
export function problemsOf(state: EditorState, path: string): Problem[] {
  const doc = state.doc;
  const at = (from: number, to: number, severity: Problem["severity"], message: string): Problem => {
    const f = Math.min(Math.max(from, 0), doc.length);
    const line = doc.lineAt(f);
    return { from: f, to: Math.min(Math.max(to, f), doc.length), line: line.number, col: f - line.from + 1, severity, message };
  };
  const lang = languageOf(path);
  if (lang === "json") {
    const text = doc.toString();
    if (!text.trim()) return [];
    try {
      JSON.parse(text);
      return [];
    } catch (e) {
      const message = e instanceof Error ? e.message : "not valid JSON";
      // Older engines give a position; newer ones quote the text instead, so the grammar's first error node says where.
      const m = /position (\d+)/.exec(message);
      let pos = m ? Number(m[1]) : -1;
      if (pos < 0) syntaxTree(state).iterate({ enter: (n) => (pos < 0 && n.type.isError ? ((pos = n.from), false) : pos < 0 ? undefined : false) });
      pos = Math.max(pos, 0);
      const short = message.replace(/,\s*(\.\.\.)?".*" is not valid JSON$/s, "").replace(/ in JSON at position \d+.*$/, "").replace(/\s*\(line \d+ column \d+\)$/, "");
      return [at(pos, pos + 1, "error", short)];
    }
  }
  if (!lang || lang === "markdown") return [];
  const out: Problem[] = [];
  syntaxTree(state).iterate({
    enter: (n) => {
      if (out.length >= MAX_PROBLEMS) return false;
      if (!n.type.isError) return undefined;
      // An error node can be empty (something was expected here): mark the next character so there is something to see.
      const to = n.to > n.from ? n.to : Math.min(n.from + 1, doc.length);
      const last = out[out.length - 1];
      if (last && n.from <= last.to + 1 && last.line === doc.lineAt(n.from).number) last.to = Math.max(last.to, to);
      else out.push(at(n.from, to, "error", "Syntax error: this is not valid here"));
      return false;
    },
  });
  return out;
}

export const toDiagnostic = (p: Problem): Diagnostic => ({ from: p.from, to: p.to, severity: p.severity, message: p.message, source: "syntax" });

/** The editor's diagnostics (from the language server) as entries of the Problems list. */
export function problemsFromDiagnostics(state: EditorState, list: Diagnostic[]): Problem[] {
  return list.slice(0, MAX_PROBLEMS).map((d) => {
    const line = state.doc.lineAt(d.from);
    return { from: d.from, to: d.to, line: line.number, col: d.from - line.from + 1, severity: d.severity === "error" ? "error" : "warning", message: d.message };
  });
}
