import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAdapter } from "@manta/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { Daemon, FLOWS_DIR } from "../src/index.ts";

const adapter: AgentAdapter = {
  id: "fake",
  capabilities: () => ({ streaming: true, ownTools: true, resumable: false, enforcement: "exact", billing: "metered" }),
  healthcheck: async () => ({ ok: true, detail: "" }),
  run: async () => ({ status: "succeeded", summary: "", artifacts: [], claims: [], usage: [] }),
  cancel: async () => {},
  stopAll: async () => {},
};

const daemons: Daemon[] = [];
afterEach(async () => {
  for (const d of daemons.splice(0)) await d.stop();
});

describe("GET /api/flows/:name", () => {
  const start = async () => {
    const daemon = new Daemon({ home: mkdtempSync(join(tmpdir(), "mantad-flows-")), port: 0, adapters: [adapter] });
    daemons.push(daemon);
    await daemon.start();
    return { daemon, get: (path: string, bearer: string | null = daemon.token) => fetch(`${daemon.url}${path}`, { headers: bearer ? { authorization: `Bearer ${bearer}` } : {} }) };
  };

  it("returns the Flow a client can draw: its nodes, the loop body and the chain", async () => {
    const { get } = await start();
    const res = await get("/api/flows/task");
    expect(res.status).toBe(200);
    const flow = (await res.json()) as { metadata: { name: string }; params: Record<string, { default: number }>; nodes: Array<{ id: string; type: string; body?: Array<{ id: string; type: string }> }>; edges: string[] };
    expect(flow.metadata.name).toBe("task");
    expect(flow.params.max_fix_iterations?.default).toBe(3);
    expect(flow.edges).toEqual(["implement_loop"]);
    const loop = flow.nodes.find((n) => n.id === "implement_loop")!;
    expect(loop.type).toBe("loop");
    expect(loop.body?.map((b) => [b.id, b.type])).toEqual([["implement", "agent"], ["verify", "action"]]);
  });

  it("says plainly when there is no such flow, and needs the token", async () => {
    const { get } = await start();
    const missing = await get("/api/flows/nope");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ error: "unknown_flow" });
    expect((await get("/api/flows/task", null)).status).toBe(401);
    expect((await get("/api/flows/task", "wrong")).status).toBe(401);
  });
});

describe("POST /api/flows/validate", () => {
  const start = async () => {
    const daemon = new Daemon({ home: mkdtempSync(join(tmpdir(), "mantad-validate-")), port: 0, adapters: [adapter] });
    daemons.push(daemon);
    await daemon.start();
    return (body: unknown, bearer: string | null = daemon.token) =>
      fetch(`${daemon.url}/api/flows/validate`, { method: "POST", headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify(body) });
  };

  it("accepts a shipped Flow", async () => {
    const post = await start();
    const text = readFileSync(join(FLOWS_DIR, "task.yaml"), "utf8");
    const res = await post({ yaml: text });
    const out = (await res.json()) as { valid: boolean; problems: unknown[]; flow: { metadata: { name: string } } };
    expect(res.status).toBe(200);
    expect(out.valid).toBe(true);
    expect(out.flow.metadata.name).toBe("task");
  });

  it("reports an unknown profile with its node and line", async () => {
    const post = await start();
    const text = readFileSync(join(FLOWS_DIR, "task.yaml"), "utf8").replace(/profile: implementer/, "profile: wizard");
    const out = (await (await post({ yaml: text })).json()) as { valid: boolean; problems: Array<{ message: string; line?: number }>; flow: unknown };
    expect(out.valid).toBe(false);
    expect(out.flow).toBeNull();
    expect(out.problems.some((p) => /unknown agent profile "wizard"/.test(p.message) && typeof p.line === "number")).toBe(true);
  });

  it("reports broken YAML as a problem, not a server error", async () => {
    const post = await start();
    const res = await post({ yaml: "nodes: [unclosed" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { valid: boolean }).valid).toBe(false);
  });

  it("needs a token and refuses an oversize or unknown body", async () => {
    const post = await start();
    expect((await post({ yaml: "x" }, null)).status).toBe(401);
    expect((await post({ yaml: "x".repeat(70 * 1024) })).status).toBeGreaterThanOrEqual(400);
    expect((await post({ yaml: "x", extra: 1 })).status).toBe(400);
  });
});

describe("POST /api/flows/simulate", () => {
  const start = async () => {
    const daemon = new Daemon({ home: mkdtempSync(join(tmpdir(), "mantad-sim-")), port: 0, adapters: [adapter] });
    daemons.push(daemon);
    await daemon.start();
    return (body: unknown, bearer: string | null = daemon.token) =>
      fetch(`${daemon.url}/api/flows/simulate`, { method: "POST", headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify(body) });
  };
  const task = readFileSync(join(FLOWS_DIR, "task.yaml"), "utf8");

  it("walks the Flow and reports the rounds of the fix loop", async () => {
    const post = await start();
    const out = (await (await post({ yaml: task, outcomes: { verify: [false, true] } })).json()) as { valid: boolean; simulation: { result: string; steps: { node: string; iteration: number }[] } };
    expect(out.valid).toBe(true);
    expect(out.simulation.result).toBe("done");
    expect(out.simulation.steps.map((s) => `${s.node}#${s.iteration}`)).toEqual(["implement#1", "verify#1", "implement#2", "verify#2"]);
  });

  it("says a Flow that does not check cannot be simulated, and needs a token and a well-formed body", async () => {
    const post = await start();
    const bad = (await (await post({ yaml: task.replace("profile: implementer", "profile: wizard") })).json()) as { valid: boolean; simulation: unknown; problems: unknown[] };
    expect(bad.valid).toBe(false);
    expect(bad.simulation).toBeNull();
    expect((await post({ yaml: task }, null)).status).toBe(401);
    expect((await post({ yaml: task, outcomes: { verify: new Array(21).fill(true) } })).status).toBe(400);
    expect((await post({ yaml: task, extra: 1 })).status).toBe(400);
  });
});

describe("POST /api/flows/edit", () => {
  const start = async () => {
    const daemon = new Daemon({ home: mkdtempSync(join(tmpdir(), "mantad-edit-")), port: 0, adapters: [adapter] });
    daemons.push(daemon);
    await daemon.start();
    return (body: unknown, bearer: string | null = daemon.token) =>
      fetch(`${daemon.url}/api/flows/edit`, { method: "POST", headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify(body) });
  };
  const task = readFileSync(join(FLOWS_DIR, "task.yaml"), "utf8");

  it("returns the text with only the gesture's change", async () => {
    const post = await start();
    const res = await post({ yaml: task, edit: { op: "set", node: "implement", field: "profile", value: "reviewer" } });
    expect(res.status).toBe(200);
    const out = (await res.json()) as { yaml: string };
    expect(out.yaml).toBe(task.replace("profile: implementer", "profile: reviewer"));
    const added = (await (await post({ yaml: task, edit: { op: "add", type: "human", after: "implement_loop" } })).json()) as { node: string; yaml: string };
    expect(added.node).toBe("human_step");
  });

  it("says why a gesture cannot be applied, and needs a token and a well-formed body", async () => {
    const post = await start();
    const bad = await post({ yaml: task, edit: { op: "move", node: "implement", by: 1 } });
    expect(bad.status).toBe(422);
    expect(JSON.stringify(await bad.json())).toContain("inside a loop");
    expect((await post({ yaml: task, edit: { op: "remove", node: "x" } }, null)).status).toBe(401);
    expect((await post({ yaml: task, edit: { op: "set", node: "implement", field: "id", value: "x" } })).status).toBe(400);
    expect((await post({ yaml: task, edit: { op: "move", node: "a", by: 2 } })).status).toBe(400);
  });
});
