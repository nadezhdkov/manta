import { describe, expect, it } from "vitest";
import type { FlowDef } from "../src/api/types.ts";
import { buildCanvas, chainIds, H, W } from "../src/lib/flow-canvas.ts";

const task: FlowDef = {
  metadata: { name: "task" },
  params: {},
  nodes: [
    { id: "plan", type: "agent", profile: "planner", name: "Make a plan" },
    { id: "look", type: "human", when: "${{ project.autonomy_level < 3 }}" },
    { id: "loop", type: "loop", until: "${{ nodes.verify.outputs.passed }}", max_iterations: 3, body: [{ id: "implement", type: "agent", profile: "implementer" }, { id: "verify", type: "action", uses: "verification.run" }] },
  ],
  edges: ["plan -> look", "loop"],
};

describe("buildCanvas", () => {
  it("reads the chain from edges written as chains or as single names", () => {
    expect(chainIds(task)).toEqual(["plan", "look", "loop"]);
    expect(chainIds({ ...task, edges: ["plan", "plan", "loop", "plan"] })).toEqual(["plan", "loop"]);
  });

  it("lays the cards out left to right, a loop's body inside a box, with an arrow between neighbours", () => {
    const g = buildCanvas(task);
    expect(g.cards.map((c) => c.id)).toEqual(["plan", "look", "implement", "verify"]);
    const xs = g.cards.map((c) => c.x);
    expect([...xs].sort((a, b) => a - b)).toEqual(xs);
    expect(g.groups).toHaveLength(1);
    const box = g.groups[0]!;
    const inner = g.cards.filter((c) => c.inLoop);
    expect(inner.every((c) => c.x >= box.x && c.x + W <= box.x + box.w && c.y >= box.y && c.y + H <= box.y + box.h)).toBe(true);
    expect(box.sub).toBe("repeats until nodes.verify.outputs.passed");
    expect(g.arrows.map((a) => a.id).sort()).toEqual(["implement>verify", "look>implement", "plan>look"]);
    expect(g.width).toBeGreaterThan(box.x + box.w);
  });

  it("says what each card is, and marks a conditional one", () => {
    const g = buildCanvas(task);
    const by = Object.fromEntries(g.cards.map((c) => [c.id, c]));
    expect(by.plan).toMatchObject({ title: "Make a plan", sub: "planner" });
    expect(by.verify).toMatchObject({ sub: "verification.run", type: "action" });
    expect(by.look?.conditional).toBe(true);
    expect(by.plan?.conditional).toBe(false);
  });

  it("marks the cards the checker has problems with, the worst one winning", () => {
    const g = buildCanvas(task, [
      { severity: "warning", message: "w", node: "plan" },
      { severity: "error", message: "e", node: "verify" },
      { severity: "warning", message: "w2", node: "verify" },
    ]);
    const by = Object.fromEntries(g.cards.map((c) => [c.id, c.problem]));
    expect(by).toMatchObject({ plan: "warning", verify: "error", look: "" });
  });

  it("copes with a node the chain names but the list lacks", () => {
    expect(buildCanvas({ ...task, edges: ["ghost -> plan"] }).cards.map((c) => c.id)).toEqual(["plan"]);
  });
});
