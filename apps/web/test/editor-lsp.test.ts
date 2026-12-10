import { EditorState } from "@codemirror/state";
import { describe, expect, it, vi } from "vitest";
import { lspHandles, makeLspClient, plainHover, toDiagnostics } from "../src/lib/editor-lsp.ts";
import { problemsFromDiagnostics } from "../src/lib/editor-problems.ts";

describe("the language server client", () => {
  it("opens a file once, sends a change only when the text changed, and keeps the calls for a file in order", async () => {
    const order: string[] = [];
    const call = vi.fn(async (_ws: string, b: { op: string; text?: string }) => {
      await new Promise((r) => setTimeout(r, b.op === "open" ? 20 : 1));
      order.push(`${b.op}${b.text ? `:${b.text}` : ""}`);
      return b.op === "diagnostics" ? { items: [] } : {};
    });
    const c = makeLspClient(call, "ws_1");
    const first = c.sync("a.ts", "one");
    const diag = c.diagnostics("a.ts"); // asked before the open has finished: must wait for it
    await Promise.all([first, diag]);
    await c.sync("a.ts", "one"); // nothing new
    await c.sync("a.ts", "two");
    expect(order).toEqual(["open:one", "diagnostics", "change:two"]);
    c.close("a.ts");
    await c.sync("a.ts", "two"); // closed: opened again
    expect(order.slice(-2)).toEqual(["close", "open:two"]);
  });

  it("keeps going after a failed call", async () => {
    const call = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValue({ items: [] });
    const c = makeLspClient(call, "ws_1");
    await expect(c.sync("a.ts", "x")).rejects.toThrow("down");
    await expect(c.sync("a.ts", "x")).resolves.toBeUndefined(); // not remembered as sent
  });

  it("places the server's positions in the text and clamps a range the text no longer has", () => {
    const state = EditorState.create({ doc: "const a = 1;\nlet b = 2;\n" });
    const d = toDiagnostics(state, [{ line: 1, character: 4, endLine: 1, endCharacter: 5, severity: "error", message: "m" }, { line: 99, character: 99, endLine: 99, endCharacter: 99, severity: "hint", message: "gone" }]);
    expect(d[0]).toMatchObject({ from: 17, to: 18, severity: "error", source: "typescript" });
    expect(d[1]!.from).toBeLessThanOrEqual(state.doc.length);
    expect(d[1]!.severity).toBe("info");
    expect(problemsFromDiagnostics(state, d)[0]).toMatchObject({ line: 2, col: 5, severity: "error" });
  });

  it("shows hover text as plain text and knows which files the server handles", () => {
    expect(plainHover("```ts\nconst a: number\n```\n\n\n\nA number.")).toBe("const a: number\n\nA number.");
    for (const p of ["a.ts", "a.TSX", "src/b.mjs", "c.jsx"]) expect(lspHandles(p)).toBe(true);
    for (const p of ["a.py", "a.json", "ts", "a.ts.bak"]) expect(lspHandles(p)).toBe(false);
  });
});
