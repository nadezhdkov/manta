import { createECDH } from "node:crypto";
import http from "node:http";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Actor, AgentAdapter } from "@manta/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { Daemon } from "../src/index.ts";
import { b64u } from "../src/webpush.ts";

const adapter: AgentAdapter = {
  id: "fake",
  capabilities: () => ({ streaming: true, ownTools: true, resumable: false, enforcement: "exact", billing: "metered" }),
  healthcheck: async () => ({ ok: true, detail: "" }),
  run: async () => ({ status: "succeeded", summary: "", artifacts: [], claims: [], usage: [] }),
  cancel: async () => {},
  stopAll: async () => {},
};

type Hit = { url: string; headers: http.IncomingHttpHeaders; bytes: number };
/** A stand-in for a push service: records what it is sent and answers with the status it was told to. */
async function pushService() {
  const hits: Hit[] = [];
  const state = { status: 201 };
  const server = http.createServer((req, res) => {
    let bytes = 0;
    req.on("data", (d: Buffer) => (bytes += d.length));
    req.on("end", () => {
      hits.push({ url: req.url ?? "", headers: req.headers, bytes });
      res.statusCode = state.status;
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const host = `127.0.0.1:${(server.address() as { port: number }).port}`;
  return { hits, state, host, close: () => new Promise<void>((r) => server.close(() => r())) };
}

const daemons: Daemon[] = [];
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(daemons.splice(0).map((d) => d.stop()));
  await Promise.all(closers.splice(0).map((c) => c()));
});

const system: Actor = { kind: "system", component: "test" };
async function start(opts: { https?: boolean } = {}) {
  const svc = await pushService();
  closers.push(svc.close);
  const home = mkdtempSync(join(tmpdir(), "mantad-push-"));
  const daemon = new Daemon({ home, port: 0, adapters: [adapter], https: opts.https ?? true, push: { allowHosts: [svc.host] } });
  daemons.push(daemon);
  await daemon.start();
  const call = (path: string, token: string, init: RequestInit = {}) => fetch(`${daemon.url}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.body ? { "content-type": "application/json" } : {}) } });
  const owner = (path: string, init?: RequestInit) => call(path, daemon.token, init);
  const code = daemon.pairing.create().code;
  const paired = (await (await fetch(`${daemon.url}/api/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, name: "phone" }) })).json()) as { device_id: string; token: string };
  const phone = (path: string, init?: RequestInit) => call(path, paired.token, init);
  const ua = createECDH("prime256v1");
  ua.generateKeys();
  const subscription = (over: Record<string, unknown> = {}) => ({ endpoint: `http://${svc.host}/send/abc`, keys: { p256dh: b64u(ua.getPublicKey()), auth: b64u(Buffer.from("0123456789abcdef")) }, approval: true, done: true, failed: true, ...over });
  // A run with a task, so events about it can be told.
  const s = daemon.store;
  s.append([
    { type: "project.added", run_id: null, task_id: null, actor: system, payload: { project_id: "prj_1", name: "demo", repo: null, path: "/work/demo" } },
    { type: "workspace.created", run_id: null, task_id: null, actor: system, payload: { workspace_id: "ws_1", project_id: "prj_1", name: "main", kind: "folder", path: "/work/demo" } },
    { type: "run.created", run_id: "run_1", task_id: null, actor: system, payload: { name: "calm-manta", workspace_id: "ws_1", prompt: "SECRET-PROMPT-TEXT", budget: 2, adapter: "fake", profile: "implementer", allow_commands: [] } },
    { type: "task.created", run_id: "run_1", task_id: "task_1", actor: system, payload: { node_id: "implement", type: "agent", profile: "implementer", adapter: "fake", max_attempts: 1 } },
  ]);
  return { daemon, svc, owner, phone, device: paired.device_id, subscription };
}

const approval = (daemon: Daemon) => daemon.store.append([{ type: "approval.requested", run_id: "run_1", task_id: "task_1", actor: system, payload: { approval_id: "apr_1", action: "cmd.exec", resource: "rm -rf /secret/path", reason: "why", summary: "AGENT-WRITTEN-SUMMARY" } }]);
const settle = async (daemon: Daemon) => { await new Promise((r) => setTimeout(r, 50)); await daemon.notifier.stop(); daemon.notifier.start(); };

describe("notifications are opt-in and per phone", () => {
  it("nothing is sent until a phone subscribes, and the key is public while the private one stays in <home>", async () => {
    const { daemon, svc, owner, phone } = await start();
    approval(daemon);
    await settle(daemon);
    expect(svc.hits).toHaveLength(0);

    const info = (await (await phone("/api/push")).json()) as { https: boolean; public_key: string; subscribed: boolean };
    expect(info).toMatchObject({ https: true, subscribed: false });
    expect(info.public_key).toHaveLength(87); // 65 bytes, base64url
    expect(statSync(join(daemon.paths.home, "vapid.json")).mode & 0o777).toBe(0o600);
    expect(readFileSync(daemon.paths.database).includes(Buffer.from('"d":'))).toBe(false); // the private scalar is not in the database
    expect((await owner("/api/push")).status).toBe(200);
  });

  it("a phone subscribes for itself; the owner's browser and other callers cannot; it needs HTTPS", async () => {
    const { owner, phone, subscription, daemon } = await start();
    expect((await owner("/api/push", { method: "PUT", body: JSON.stringify(subscription()) })).status).toBe(403); // policy: only a phone, for itself
    expect((await phone("/api/push", { method: "PUT", body: JSON.stringify(subscription()) })).status).toBe(200);
    expect(daemon.store.listPushSubs()).toHaveLength(1);
    const events = daemon.store.events({ afterSeq: 0, limit: 200 }).filter((e) => e.type === "device.push_subscribed");
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain('"d"'); // no private key in an event
    expect((await (await phone("/api/push")).json())).toMatchObject({ subscribed: true, approval: true });

    const plain = await start({ https: false });
    const res = await plain.phone("/api/push", { method: "PUT", body: JSON.stringify(plain.subscription()) });
    expect(res.status).toBe(409);
    expect((await (await plain.phone("/api/push")).json())).toMatchObject({ https: false, public_key: null });
  });

  it("refuses an endpoint that is not a push service, and keys that are not keys", async () => {
    const { phone, subscription } = await start();
    expect((await phone("/api/push", { method: "PUT", body: JSON.stringify(subscription({ endpoint: "https://evil.example/x" })) })).status).toBe(400);
    expect((await phone("/api/push", { method: "PUT", body: JSON.stringify(subscription({ endpoint: "https://127.0.0.1/x" })) })).status).toBe(400);
    expect((await phone("/api/push", { method: "PUT", body: JSON.stringify({ ...subscription(), keys: { p256dh: "AAAA", auth: "AAAA" } }) })).status).toBe(400);
    expect((await phone("/api/push", { method: "PUT", body: JSON.stringify({ ...subscription(), extra: 1 }) })).status).toBe(400);
  });
});

describe("the reaction to events", () => {
  it("sends one push for an approval: encrypted, signed, only to the kinds the phone chose, and never the agent's words", async () => {
    const { daemon, svc, phone, subscription, device } = await start();
    await phone("/api/push", { method: "PUT", body: JSON.stringify(subscription()) });
    approval(daemon);
    await settle(daemon);
    expect(svc.hits).toHaveLength(1);
    const hit = svc.hits[0]!;
    expect(hit.url).toBe("/send/abc");
    expect(hit.headers["content-encoding"]).toBe("aes128gcm");
    expect(hit.headers.authorization).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]{87}$/);
    expect(hit.headers.urgency).toBe("high");
    expect(hit.bytes).toBeGreaterThan(100);
    const sent = daemon.store.events({ afterSeq: 0, limit: 200 }).filter((e) => e.type === "notification.sent");
    expect(sent.map((e) => e.payload)).toEqual([{ device_id: device, kind: "approval", ok: true, status: 201 }]);
    expect(JSON.stringify(sent)).not.toContain("AGENT-WRITTEN-SUMMARY");

    // done and failed: only if chosen
    await phone("/api/push", { method: "PUT", body: JSON.stringify(subscription({ done: false })) });
    daemon.store.append([{ type: "run.status_changed", run_id: "run_1", task_id: null, actor: system, payload: { from: "created", to: "executing" } }]);
    daemon.store.append([{ type: "run.status_changed", run_id: "run_1", task_id: null, actor: system, payload: { from: "executing", to: "done" } }]);
    await settle(daemon);
    expect(svc.hits).toHaveLength(1); // "done" was switched off
  });

  it("describes events in Manta's own words: the run's name and its state, a link, nothing else", async () => {
    const { daemon } = await start();
    const e = approval(daemon)[0]!;
    const d = daemon.notifier.describe(e)!;
    expect(d.kind).toBe("approval");
    expect(d.message).toEqual({ title: "calm-manta needs your approval", body: "Open Manta to review and decide.", url: "/runs/calm-manta", tag: "approval-run_1" });
    expect(JSON.stringify(d.message)).not.toMatch(/SECRET|AGENT-WRITTEN|rm -rf/);
  });

  it("a chat turn is the owner talking to an agent: no push for it", async () => {
    const { daemon } = await start();
    daemon.store.append([
      { type: "run.created", run_id: "run_chat", task_id: null, actor: system, payload: { name: "chatty", workspace_id: "ws_1", prompt: "hi", budget: 1, adapter: "fake", profile: "implementer", allow_commands: [], flow_name: "chat" } },
      { type: "task.created", run_id: "run_chat", task_id: "task_chat", actor: system, payload: { node_id: "turn", type: "agent", profile: "implementer", adapter: "fake", max_attempts: 1 } },
    ]);
    const e = daemon.store.append([{ type: "approval.requested", run_id: "run_chat", task_id: "task_chat", actor: system, payload: { approval_id: "apr_c", action: "cmd.exec", resource: "x", reason: "r", summary: "s" } }])[0]!;
    expect(daemon.notifier.describe(e)).toBeUndefined();
  });

  it("a push service that says the subscription is gone drops it; a revoked phone is not pushed", async () => {
    const { daemon, svc, phone, owner, subscription, device } = await start();
    await phone("/api/push", { method: "PUT", body: JSON.stringify(subscription()) });
    svc.state.status = 410;
    approval(daemon);
    await settle(daemon);
    expect(daemon.store.listPushSubs()).toHaveLength(0);
    expect(daemon.store.events({ afterSeq: 0, limit: 200 }).some((e) => e.type === "device.push_unsubscribed" && (e.payload as { reason: string }).reason === "gone")).toBe(true);

    svc.state.status = 201;
    await phone("/api/push", { method: "PUT", body: JSON.stringify(subscription()) });
    expect((await owner(`/api/devices/${device}`, { method: "DELETE" })).status).toBe(200);
    expect(daemon.store.listPushSubs()).toHaveLength(0); // revoking a phone ends its subscription
  });

  it("turning it off removes the subscription, and nothing is sent after", async () => {
    const { daemon, svc, phone, subscription } = await start();
    await phone("/api/push", { method: "PUT", body: JSON.stringify(subscription()) });
    expect((await phone("/api/push", { method: "DELETE" })).status).toBe(200);
    expect(daemon.store.listPushSubs()).toHaveLength(0);
    approval(daemon);
    await settle(daemon);
    expect(svc.hits).toHaveLength(0);
  });

  it("the Policy Engine decides every send: a denied send goes nowhere", async () => {
    const { daemon, svc, phone, subscription } = await start();
    await phone("/api/push", { method: "PUT", body: JSON.stringify(subscription()) });
    (daemon.policy as { decide: unknown }).decide = (a: Actor, action: string) => ({ effect: action === "notification.send" ? "deny" : "allow", reason: "test" });
    approval(daemon);
    await settle(daemon);
    expect(svc.hits).toHaveLength(0);
  });
});
