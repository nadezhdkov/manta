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

const mine = readFileSync(join(FLOWS_DIR, "task.yaml"), "utf8").replace(/name: task\b/, "name: mine");

async function start() {
  const daemon = new Daemon({ home: mkdtempSync(join(tmpdir(), "mantad-studio-")), port: 0, adapters: [adapter] });
  daemons.push(daemon);
  await daemon.start();
  const call = (path: string, init: RequestInit = {}, bearer: string | null = daemon.token) =>
    fetch(`${daemon.url}${path}`, { ...init, headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) } });
  const json = (method: string, path: string, body?: unknown, bearer?: string | null) => call(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, bearer);
  return { daemon, json };
}

describe("Flow Studio: drafts and versions", () => {
  it("saves a draft, guards it by revision, publishes it, and lists the Flow for runs", async () => {
    const { json } = await start();
    const saved = await json("PUT", "/api/studio/flows/mine", { yaml: mine, base_revision: 0 });
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as { revision: number }).revision).toBe(1);
    const stale = await json("PUT", "/api/studio/flows/mine", { yaml: mine, base_revision: 0 });
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as { error: string }).error).toBe("stale_revision");

    expect((await json("POST", "/api/studio/flows/mine/publish", { base_revision: 1 })).status).toBe(200);
    const detail = (await (await json("GET", "/api/studio/flows/mine")).json()) as { draft: unknown; versions: { version: number }[]; latest: { version: number } };
    expect(detail.draft).toBeNull(); // publishing consumes the draft
    expect(detail.versions.map((v) => v.version)).toEqual([1]);

    const flows = (await (await json("GET", "/api/flows")).json()) as { name: string; source: string; version?: number }[];
    expect(flows.find((f) => f.name === "mine")).toMatchObject({ source: "studio", version: 1 });
    expect(flows.find((f) => f.name === "task")).toMatchObject({ source: "builtin" });
    expect((await json("GET", "/api/flows/mine")).status).toBe(200);
  });

  it("lets a draft be invalid but refuses to publish one, and one whose name does not match", async () => {
    const { json } = await start();
    expect((await json("PUT", "/api/studio/flows/broken", { yaml: "nodes: [unclosed", base_revision: 0 })).status).toBe(200);
    expect((await json("POST", "/api/studio/flows/broken/publish", { base_revision: 1 })).status).toBe(422);
    await json("PUT", "/api/studio/flows/other", { yaml: mine, base_revision: 0 }); // metadata.name is "mine"
    const res = await json("POST", "/api/studio/flows/other/publish", { base_revision: 1 });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { message: string }).message).toMatch(/metadata\.name/);
  });

  it("discards a draft, and answers 404 for what is not there", async () => {
    const { json } = await start();
    await json("PUT", "/api/studio/flows/tmp", { yaml: "x", base_revision: 0 });
    expect((await json("DELETE", "/api/studio/flows/tmp", { base_revision: 5 })).status).toBe(409);
    expect((await json("DELETE", "/api/studio/flows/tmp", { base_revision: 1 })).status).toBe(200);
    expect((await json("DELETE", "/api/studio/flows/tmp", { base_revision: 1 })).status).toBe(404);
    expect((await json("GET", "/api/studio/flows/tmp")).status).toBe(404);
    expect((await json("POST", "/api/studio/flows/nope/publish", { base_revision: 1 })).status).toBe(404);
  });

  it("serves the YAML of a built-in and of a published Flow, for a copy to start from", async () => {
    const { json } = await start();
    const builtin = (await (await json("GET", "/api/flows/task/source")).json()) as { source: string; yaml: string };
    expect(builtin.source).toBe("builtin");
    expect(builtin.yaml).toBe(readFileSync(join(FLOWS_DIR, "task.yaml"), "utf8"));
    expect((await json("GET", "/api/flows/mine/source")).status).toBe(404);
    await json("PUT", "/api/studio/flows/mine", { yaml: mine, base_revision: 0 });
    await json("POST", "/api/studio/flows/mine/publish", { base_revision: 1 });
    expect(await (await json("GET", "/api/flows/mine/source")).json()).toMatchObject({ source: "studio", version: 1, yaml: mine });
  });

  it("does not let an owner's Flow take a built-in's name or a bad name", async () => {
    const { json } = await start();
    expect((await json("PUT", "/api/studio/flows/task", { yaml: mine, base_revision: 0 })).status).toBe(409);
    expect((await json("PUT", "/api/studio/flows/Bad_Name", { yaml: mine, base_revision: 0 })).status).toBe(400);
  });

  it("is for the owner at a computer: no token, no phone", async () => {
    const { daemon, json } = await start();
    expect((await json("PUT", "/api/studio/flows/mine", { yaml: mine, base_revision: 0 }, null)).status).toBe(401);
    const created = await fetch(`${daemon.url}/api/devices/pairing`, { method: "POST", headers: { authorization: `Bearer ${daemon.token}` } });
    expect(created.status).toBe(201);
    const { code } = (await created.json()) as { code: string };
    const paired = await fetch(`${daemon.url}/api/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, name: "Pixel" }) });
    expect(paired.status).toBe(201);
    const phone = (await paired.json()) as { token: string };
    expect(phone.token).toBeTruthy();
    const res = await json("PUT", "/api/studio/flows/mine", { yaml: mine, base_revision: 0 }, phone.token);
    expect(res.status).toBe(403);
    expect(daemon.store.getFlowDraft("mine")).toBeUndefined();
    expect((await json("POST", "/api/studio/flows/mine/publish", { base_revision: 1 }, phone.token)).status).toBe(403);
  });
});
