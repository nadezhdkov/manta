import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { loadLanguage } from "../src/lib/editor-lang.ts";
import { outlineOf } from "../src/lib/editor-outline.ts";

async function outline(path: string, doc: string) {
  const lang = await loadLanguage(path);
  return outlineOf(EditorState.create({ doc, extensions: lang ? [lang] : [] }));
}

describe("outline", () => {
  it("lists functions, classes with their methods, types and arrow-function constants of TypeScript", async () => {
    const o = await outline("a.ts", ["export function alpha() {}", "const data = 1;", "const beta = (x: number) => x;", "export class Box {", "  open() {}", "  close() {}", "}", "interface Shape { a: 1 }", "type Id = string;"].join("\n"));
    expect(o.map((i) => `${i.kind}:${i.name}@${i.line}/${i.depth}`)).toEqual(["function:alpha@1/0", "function:beta@3/0", "class:Box@4/0", "method:open@5/1", "method:close@6/1", "type:Shape@8/0", "type:Id@9/0"]);
  });

  it("lists Python functions and classes", async () => {
    const o = await outline("a.py", "def top():\n    pass\n\nclass K:\n    def m(self):\n        pass\n");
    expect(o.map((i) => `${i.kind}:${i.name}@${i.line}/${i.depth}`)).toEqual(["function:top@1/0", "class:K@4/0", "function:m@5/1"]);
  });

  it("lists Markdown headings by level", async () => {
    const o = await outline("a.md", "# Title\n\ntext\n\n## Part one\n\n### Deep ###\n");
    expect(o).toEqual([{ kind: "heading", name: "Title", line: 1, depth: 0 }, { kind: "heading", name: "Part one", line: 5, depth: 1 }, { kind: "heading", name: "Deep", line: 7, depth: 2 }]);
  });

  it("has nothing for plain text or JSON", async () => {
    expect(await outline("a.txt", "just text")).toEqual([]);
    expect(await outline("a.json", '{"a": 1}')).toEqual([]);
  });
});
