import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import net from "node:net";
import type { AgentAdapter } from "@manta/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { startWithFreePort } from "./free-port.ts";
import { Daemon, findNginx } from "../src/index.ts";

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

async function start(nginx?: string) {
  const daemon = nginx
    ? await startWithFreePort((port) => new Daemon({ home: mkdtempSync(join(tmpdir(), "mantad-dev-")), port, adapters: [adapter], edge: { nginx } }))
    : await (async () => { const d = new Daemon({ home: mkdtempSync(join(tmpdir(), "mantad-dev-")), port: 0, adapters: [adapter] }); await d.start(); return d; })();
  daemons.push(daemon);
  const call = (path: string, init: RequestInit & { bearer?: string } = {}) => {
    const { bearer, ...rest } = init;
    return fetch(`${daemon.url}${path}`, { ...rest, headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...(rest.body ? { "content-type": "application/json" } : {}) } });
  };
  const owner = (path: string, init: RequestInit = {}) => call(path, { ...init, bearer: daemon.token });
  const newCode = async () => ((await (await owner("/api/devices/pairing", { method: "POST" })).json()) as { code: string }).code;
  const pair = (code: string, name = "My phone") => call("/api/pair", { method: "POST", body: JSON.stringify({ code, name }) });
  const pairPhone = async (name = "My phone") => (await (await pair(await newCode(), name)).json()) as { device_id: string; token: string };
  return { daemon, call, owner, newCode, pair, pairPhone };
}

describe("pairing a phone", () => {
  it("gives a one-time code to the owner, and a device token to whoever presents it", async () => {
    const { daemon, owner, call, newCode, pair } = await start();
    const created = await owner("/api/devices/pairing", { method: "POST" });
    expect(created.status).toBe(201);
    const { code, expires_at } = (await created.json()) as { code: string; expires_at: string };
    expect(code).toMatch(/^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
    expect(Date.parse(expires_at)).toBeGreaterThan(Date.now());

    const res = await pair(code, "Pixel 9");
    expect(res.status).toBe(201);
    const { device_id, token } = (await res.json()) as { device_id: string; token: string };
    expect(token).toMatch(/^mdt_[0-9a-f]{64}$/);
    expect((await pair(code)).status).toBe(401); // once only

    expect((await call("/api/projects", { bearer: token })).status).toBe(200);
    expect(await (await call("/api/me", { bearer: token })).json()).toMatchObject({ role: "device", device: { id: device_id, name: "Pixel 9" } });
    expect(await (await owner("/api/me")).json()).toEqual({ role: "owner" });
    expect(((await (await owner("/api/devices")).json()) as { name: string }[]).map((d) => d.name)).toEqual(["Pixel 9"]);
    void newCode;

    // The log has who did what, never the code or the token.
    const events = daemon.store.events({ afterSeq: 0, limit: 100 }).filter((e) => e.type.startsWith("device."));
    expect(events.map((e) => e.type)).toEqual(["device.pairing_opened", "device.paired"]);
    expect(events[1]!.actor).toEqual({ kind: "user", via: "mobile", device_id });
    const log = JSON.stringify(events);
    expect(log).not.toContain(token);
    expect(log).not.toContain(code);
    expect(log).not.toContain(code.replace("-", ""));
  });

  it("needs no token to pair, but every other call does", async () => {
    const { call } = await start();
    expect((await call("/api/pair", { method: "POST", body: JSON.stringify({ code: "AAAA-AAAA", name: "x" }) })).status).toBe(401); // wrong code, not "no token"
    expect((await call("/api/devices/pairing", { method: "POST" })).status).toBe(401);
    expect((await call("/api/devices")).status).toBe(401);
    expect((await call("/api/pair")).status).not.toBe(200); // GET is not a route
  });

  it("rejects a bad name or an unexpected field before it touches the code", async () => {
    const { call, newCode } = await start();
    const code = await newCode();
    for (const body of [{ code, name: "" }, { code, name: "a".repeat(61) }, { code, name: "bad\nname" }, { code }, { code, name: "x", admin: true }]) {
      expect((await call("/api/pair", { method: "POST", body: JSON.stringify(body) })).status, JSON.stringify(body)).toBe(400);
    }
    expect((await call("/api/pair", { method: "POST", body: JSON.stringify({ code, name: "ok" }) })).status).toBe(201); // none of that spent it
  });

  it("locks pairing after too many wrong codes, even for the right one, and burns the codes", async () => {
    const { call, newCode, pair, owner } = await start();
    const code = await newCode();
    const wrong = () => call("/api/pair", { method: "POST", body: JSON.stringify({ code: "AAAA-AAAA", name: "x" }) });
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await wrong()).status);
    expect(statuses).toEqual([401, 401, 401, 401, 429, 429]);
    const locked = await pair(code);
    expect(locked.status).toBe(429);
    expect(await locked.json()).toMatchObject({ error: "pairing_locked" });
    expect((await owner("/api/devices")).status).toBe(200); // the owner is not locked out of anything else
  });
});

describe("what a paired phone may do", () => {
  it("reads and acts on runs, but cannot pair, add projects or revoke another device", async () => {
    const { call, owner, pairPhone } = await start();
    const a = await pairPhone("A");
    const b = await pairPhone("B");
    expect((await call("/api/runs", { bearer: a.token })).status).toBe(200);
    expect((await call("/api/devices/pairing", { method: "POST", bearer: a.token })).status).toBe(403);
    expect((await call("/api/projects", { method: "POST", bearer: a.token, body: JSON.stringify({ path: "/tmp" }) })).status).toBe(403);
    expect((await call(`/api/devices/${b.device_id}`, { method: "DELETE", bearer: a.token })).status).toBe(403);
    expect(((await (await owner("/api/devices")).json()) as unknown[]).length).toBe(2); // nothing was revoked
  });

  it("is refused with the daemon token's name in the query, or a made-up device token", async () => {
    const { call, pairPhone } = await start();
    const a = await pairPhone();
    expect((await call(`/api/events?token=${a.token}`)).status).toBe(401); // the query takes only the daemon's token
    expect((await call("/api/runs", { bearer: `mdt_${"0".repeat(64)}` })).status).toBe(401);
    expect((await call("/api/runs", { bearer: a.token.slice(0, -1) })).status).toBe(401);
  });

  it("signs itself out, and the token stops working at once", async () => {
    const { call, pairPhone } = await start();
    const a = await pairPhone();
    expect((await call(`/api/devices/${a.device_id}`, { method: "DELETE", bearer: a.token })).status).toBe(200);
    expect((await call("/api/runs", { bearer: a.token })).status).toBe(401);
    expect((await call(`/api/devices/${a.device_id}`, { method: "DELETE", bearer: a.token })).status).toBe(401);
  });

  it("is revoked by the owner, and its open event stream ends", async () => {
    const { daemon, call, owner, pairPhone } = await start();
    const a = await pairPhone();
    const res = await call("/api/events", { bearer: a.token });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    await reader.read(); // ": connected"
    const ended = (async () => {
      for (;;) {
        const { done } = await reader.read();
        if (done) return true;
      }
    })();
    expect((await owner(`/api/devices/${a.device_id}`, { method: "DELETE" })).status).toBe(200);
    expect(await Promise.race([ended, new Promise((r) => setTimeout(() => r(false), 3000))])).toBe(true);
    expect((await owner(`/api/devices/${a.device_id}`, { method: "DELETE" })).status).toBe(404); // already revoked
    expect(daemon.store.events({ afterSeq: 0, limit: 100 }).filter((e) => e.type === "device.revoked")).toHaveLength(1);
  });
});

describe.skipIf(!findNginx())("pairing behind nginx", () => {
  it("lets a device token through the first gate, refuses malformed ones there, and leaves /api/pair open", async () => {
    const { call, pair, newCode } = await start(findNginx()!);
    const { token } = (await (await pair(await newCode())).json()) as { token: string };
    expect((await call("/api/runs", { bearer: token })).status).toBe(200);
    expect((await call("/api/runs", { bearer: `mdt_${"g".repeat(64)}` })).status).toBe(401);
    expect((await call("/api/runs", { bearer: "mdt_short" })).status).toBe(401);
    expect((await call("/api/pair")).status).toBe(403); // only POST
    expect((await call("/api/pair", { method: "POST", body: JSON.stringify({ code: "x".repeat(2000), name: "n" }) })).status).toBe(413); // 1k body limit
    expect((await call("/api/devices/pairing", { method: "POST", bearer: token })).status).toBe(403); // the daemon's policy still decides
  });

  it("limits how fast codes can be tried", async () => {
    const { call } = await start(findNginx()!);
    const statuses: number[] = [];
    for (let i = 0; i < 9; i++) statuses.push((await call("/api/pair", { method: "POST", body: JSON.stringify({ code: "AAAA-AAAA", name: "x" }) })).status);
    expect(statuses).toContain(429);
    expect(statuses.filter((s) => s === 401).length).toBeLessThanOrEqual(6);
  });
});
