import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkFlow, editFlow, type FlowEdit } from "../src/index.ts";

const flowsDir = fileURLToPath(new URL("../../../flows/", import.meta.url));
const review = readFileSync(`${flowsDir}review.yaml`, "utf8");
const task = readFileSync(`${flowsDir}task.yaml`, "utf8");
const catalog = { profiles: ["triager", "planner", "explorer", "implementer", "reviewer"], adapters: ["claude-code", "codex"] };

const ok = (source: string, edit: FlowEdit): string => {
  const r = editFlow(source, edit);
  if (!r.ok) throw new Error(r.error);
  return r.yaml;
};
const valid = (y: string): boolean => !checkFlow(y, catalog).problems.some((p) => p.severity === "error");
const lines = (s: string): string[] => s.split("\n");
const changed = (a: string, b: string): number => lines(a).filter((l, i) => l !== lines(b)[i]).length;

describe("editFlow: lossless", () => {
  it("changing one property changes one line and keeps comments, order and blank lines", () => {
    const out = ok(task, { op: "set", node: "implement", field: "profile", value: "reviewer" });
    expect(out).toContain("profile: reviewer");
    expect(lines(out)).toHaveLength(lines(task).length);
    expect(changed(task, out)).toBe(1);
    expect(out.startsWith("# A run started from a prompt")).toBe(true);
  });

  it("edits a step inside a loop and a loop's own limit, turning a number string into a number", () => {
    const a = ok(task, { op: "set", node: "implement_loop", field: "max_iterations", value: "5" });
    expect(a).toContain("max_iterations: 5\n");
    expect(valid(a)).toBe(true);
    const b = ok(task, { op: "set", node: "verify", field: "name", value: "Run the checks" });
    expect(b).toMatch(/- id: verify\n\s+type: action\n[\s\S]*name: Run the checks|name: Run the checks/);
    expect(valid(b)).toBe(true);
  });

  it("an empty value removes an optional property and is refused for a required one", () => {
    const a = ok(task, { op: "set", node: "verify", field: "name", value: "x" });
    expect(ok(a, { op: "set", node: "verify", field: "name", value: null })).not.toContain("name: x");
    expect(editFlow(task, { op: "set", node: "implement", field: "profile", value: "" })).toMatchObject({ ok: false });
  });

  it("refuses a property the node type does not have, an unknown node and text that does not parse", () => {
    expect(editFlow(task, { op: "set", node: "verify", field: "profile", value: "x" })).toMatchObject({ ok: false, error: expect.stringContaining("action node has no") });
    expect(editFlow(task, { op: "set", node: "nope", field: "name", value: "x" })).toMatchObject({ ok: false });
    expect(editFlow("a: [", { op: "remove", node: "x" })).toMatchObject({ ok: false });
  });
});

describe("editFlow: the chain", () => {
  const three = `apiVersion: manta/v1
kind: Flow
metadata: { name: t }
nodes:
  - { id: plan, type: agent, profile: planner }
  - { id: build, type: agent, profile: implementer }
  - { id: look, type: human, instructions: Look. }
edges:
  - plan -> build -> look
`;
  const orderOf = (y: string): string[] => (checkFlow(y, catalog).flow?.edges ?? []).flatMap((e) => e.split("->").map((s) => s.trim()));

  it("moves a node and keeps a chain a chain", () => {
    const out = ok(three, { op: "move", node: "look", by: -1 });
    expect(orderOf(out)).toEqual(["plan", "look", "build"]);
    expect(out).toContain("- plan -> look -> build");
    expect(editFlow(three, { op: "move", node: "plan", by: -1 })).toMatchObject({ ok: false, error: expect.stringContaining("first") });
  });

  it("keeps a list of single names a list", () => {
    const list = three.replace("  - plan -> build -> look", "  - plan\n  - build\n  - look");
    const out = ok(list, { op: "move", node: "plan", by: 1 });
    expect(out).toMatch(/edges:\n  - build\n  - plan\n  - look/);
  });

  it("adds a node after another, with a free id, and the Flow still checks", () => {
    const a = ok(three, { op: "add", type: "agent", after: "plan" });
    expect(orderOf(a)).toEqual(["plan", "agent", "build", "look"]);
    const b = ok(a, { op: "add", type: "agent", after: null });
    expect(orderOf(b)).toEqual(["plan", "agent", "build", "look", "agent_2"]);
    expect(valid(b)).toBe(true);
    const c = ok(b, { op: "add", type: "action", after: "build" });
    expect(c).toContain("uses: verification.run");
    expect(valid(c)).toBe(true);
  });

  it("removes a node from the nodes and from the chain, but never the last one", () => {
    const out = ok(three, { op: "remove", node: "build" });
    expect(orderOf(out)).toEqual(["plan", "look"]);
    expect(out).not.toContain("id: build");
    expect(valid(out)).toBe(true);
    const one = ok(ok(three, { op: "remove", node: "build" }), { op: "remove", node: "look" });
    expect(editFlow(one, { op: "remove", node: "plan" })).toMatchObject({ ok: false });
  });

  it("removes a step of a loop body but not the only one, and only top-level nodes move", () => {
    const out = ok(review, { op: "remove", node: "verify" });
    expect(out).not.toContain("id: verify");
    expect(editFlow(task, { op: "move", node: "implement", by: 1 })).toMatchObject({ ok: false, error: expect.stringContaining("inside a loop") });
  });
});

describe("checkFlow keeps what it could read", () => {
  it("gives the Flow as written when only a rule fails, and nothing when the text has the wrong shape", () => {
    const bad = task.replace("uses: verification.run", "uses: bogus.thing");
    const r = checkFlow(bad, catalog);
    expect(r.flow).toBeNull();
    expect(r.problems.find((p) => p.message.includes("unknown action"))?.node).toBe("verify");
    expect(r.readable?.nodes[0]?.id).toBe("implement_loop");
    const wrong = checkFlow("apiVersion: manta/v1\nkind: Flow\nnodes: nope\n", catalog);
    expect(wrong.readable).toBeUndefined();
    expect(checkFlow("a: [", catalog).readable).toBeUndefined();
  });
});
