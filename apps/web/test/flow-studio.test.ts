import { describe, expect, it } from "vitest";
import { nameProblem, renamed } from "../src/lib/flow-studio.ts";

describe("flow studio helpers", () => {
  it("accepts a good name and says why a bad or taken one is refused", () => {
    expect(nameProblem("my-flow", ["task"])).toBe("");
    expect(nameProblem("My_Flow", [])).toMatch(/lowercase/);
    expect(nameProblem("1flow", [])).toMatch(/lowercase/);
    expect(nameProblem("a".repeat(41), [])).toMatch(/40/);
    expect(nameProblem("task", ["task"])).toMatch(/already/);
  });

  it("renames only metadata.name and keeps the rest byte for byte", () => {
    const text = "# note\napiVersion: manta/v1\nkind: Flow\nmetadata:\n  name: review\n  description: x\nnodes:\n  - id: a\n    name: review\n";
    expect(renamed(text, "mine")).toBe(text.replace("  name: review\n  description", "  name: mine\n  description"));
    expect(renamed("kind: Flow\n", "mine")).toBeUndefined();
  });
});
