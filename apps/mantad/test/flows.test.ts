import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAdapter } from "@manta/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { Daemon } from "../src/index.ts";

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
