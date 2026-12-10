import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { loadLanguage } from "../src/lib/editor-lang.ts";
import { problemsOf } from "../src/lib/editor-problems.ts";

async function problems(path: string, doc: string) {
  const lang = await loadLanguage(path);
  const state = EditorState.create({ doc, extensions: lang ? [lang] : [] });
  return problemsOf(state, path);
}

describe("problems", () => {
  it("says where JSON stops parsing, with the parser's message", async () => {
    const p = await problems("a.json", '{\n  "a": 1,\n  "b": ,\n}');
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ severity: "error", line: 3 });
    expect(p[0]!.message.length).toBeGreaterThan(5);
    expect(p[0]!.message).not.toMatch(/\n|is not valid JSON/); // the quoted text is cut: the editor already shows it
    expect(await problems("a.json", '{"a": [1, 2]}')).toEqual([]);
    expect(await problems("a.json", "  \n")).toEqual([]);
  });

  it("marks where the grammar could not read TypeScript, and is quiet for valid code", async () => {
    expect(await problems("ok.ts", "export function f(a: number): number {\n  return a + 1;\n}\n")).toEqual([]);
    const p = await problems("bad.ts", "const a = (1 + ;\nfunction ok() {}\n");
    expect(p.length).toBeGreaterThan(0);
    expect(p[0]).toMatchObject({ severity: "error", line: 1 });
    expect(p[0]!.message).toContain("Syntax error");
  });

  it("finds a Python slip, and has nothing for plain text or Markdown", async () => {
    expect((await problems("a.py", "def f(:\n    pass\n")).length).toBeGreaterThan(0);
    expect(await problems("a.txt", "((( not code")).toEqual([]);
    expect(await problems("a.md", "# ok ((\n")).toEqual([]);
  });

  it("stays bounded on a file full of errors", async () => {
    expect((await problems("big.ts", "let = ;\n".repeat(500))).length).toBeLessThanOrEqual(100);
  });
});
