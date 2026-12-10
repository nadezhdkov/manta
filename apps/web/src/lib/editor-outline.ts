import { ensureSyntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";

/** One entry of a file's outline: what it is, its name, its line and how deep it is nested. */
export type OutlineItem = { kind: "function" | "class" | "method" | "heading" | "type" | "variable"; name: string; line: number; depth: number };

const MAX_ITEMS = 500;
/** The part of a syntax node this file reads (the parser package is not a direct dependency). */
type Node = { name: string; from: number; to: number; firstChild: Node | null; nextSibling: Node | null };

/**
 * The structure of a file, read from the syntax tree the editor already builds (no extra parser). JavaScript and TypeScript:
 * functions, classes, methods, interfaces, types and top-level constants; Python: functions and classes; Markdown: headings.
 * Other languages have no outline yet.
 */
export function outlineOf(state: EditorState): OutlineItem[] {
  const tree = ensureSyntaxTree(state, state.doc.length, 200);
  if (!tree) return [];
  const doc = state.doc;
  const items: OutlineItem[] = [];
  const text = (from: number, to: number): string => doc.sliceString(from, Math.min(to, from + 120));
  const add = (kind: OutlineItem["kind"], name: string, pos: number, depth: number): void => {
    if (name && items.length < MAX_ITEMS) items.push({ kind, name: name.trim(), line: doc.lineAt(pos).number, depth });
  };
  const nameOf = (node: Node, ...types: string[]): { text: string; from: number } | null => {
    for (let c = node.firstChild; c; c = c.nextSibling) if (types.includes(c.name)) return { text: text(c.from, c.to), from: c.from };
    return null;
  };
  let depth = 0;
  tree.iterate({
    enter: (n) => {
      const nm = n.name;
      let kind: OutlineItem["kind"] | null = null;
      let name: { text: string; from: number } | null = null;
      if (nm === "FunctionDeclaration" || nm === "FunctionDefinition") (kind = "function"), (name = nameOf(n.node, "VariableDefinition", "VariableName"));
      else if (nm === "ClassDeclaration" || nm === "ClassDefinition") (kind = "class"), (name = nameOf(n.node, "VariableDefinition", "TypeDefinition", "VariableName"));
      else if (nm === "MethodDeclaration") (kind = "method"), (name = nameOf(n.node, "PropertyDefinition"));
      else if (nm === "InterfaceDeclaration" || nm === "TypeAliasDeclaration" || nm === "EnumDeclaration") (kind = "type"), (name = nameOf(n.node, "TypeDefinition", "VariableDefinition"));
      else if (/^ATXHeading[1-6]$/.test(nm)) {
        const level = Number(nm.slice(-1));
        add("heading", text(n.from, n.to).replace(/^#{1,6}\s*/, "").replace(/\s*#*\s*$/, ""), n.from, level - 1);
        return false;
      } else if (nm === "VariableDeclaration" && n.node.parent?.name === "Script") {
        // `const name = ...` at the top level: shown when it holds a function, otherwise it is just data
        const d = nameOf(n.node, "VariableDefinition");
        const fn = n.node.getChild("ArrowFunction") ?? n.node.getChild("FunctionExpression");
        if (d && fn) add("function", d.text, d.from, depth);
        return false;
      }
      if (kind && name) {
        add(kind, name.text, name.from, depth);
        if (kind === "class") depth++;
      }
      return undefined;
    },
    leave: (n) => {
      if (n.name === "ClassDeclaration" || n.name === "ClassDefinition") depth--;
    },
  });
  return items;
}
