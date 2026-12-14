import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAdapter } from "@manta/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { Daemon } from "../src/index.ts";
import { pictureKind } from "../src/attachments.ts";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]);
const seen: string[] = [];
const adapter: AgentAdapter = {
  id: "claude-code",
  capabilities: () => ({ streaming: true, ownTools: true, resumable: false, enforcement: "exact", billing: "metered" }),
  healthcheck: async () => ({ ok: true, detail: "" }),
  run: async (ctx) => (seen.push(ctx.instructions), { status: "succeeded", summary: "done", artifacts: [], claims: [], usage: [] }),
  cancel: async () => {},
  stopAll: async () => {},
};
const daemons: Daemon[] = [];
afterEach(async () => {
  seen.length = 0;
  for (const d of daemons.splice(0)) await d.stop();
});

async function start() {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "att-repo-")));
  const sh = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a]);
  sh("init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.txt"), "a");
  sh("add", "-A");
  sh("commit", "-q", "-m", "init");
  const home = mkdtempSync(join(tmpdir(), "att-home-"));
  const daemon = new Daemon({ home, port: 0, adapters: [adapter] });
  daemons.push(daemon);
  await daemon.start();
  const H = { authorization: `Bearer ${daemon.token}` };
  const json = { ...H, "content-type": "application/json" };
  await fetch(`${daemon.url}/api/projects`, { method: "POST", headers: json, body: JSON.stringify({ path: repo }) });
  const pid = ((await (await fetch(`${daemon.url}/api/projects`, { headers: H })).json()) as Array<{ id: string }>)[0]!.id;
  const upload = (body: Buffer, type = "image/png", headers: Record<string, string> = H) => fetch(`${daemon.url}/api/attachments`, { method: "POST", headers: { ...headers, "content-type": type }, body });
  return { daemon, home, repo, H, json, pid, upload };
}

describe("picture attachments", () => {
  it("knows a picture by its first bytes, not its name", () => {
    expect(pictureKind(PNG)).toBe("png");
    expect(pictureKind(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>1</script></svg>"))).toBeUndefined();
    expect(pictureKind(Buffer.from("#!/bin/sh\necho hi\n"))).toBeUndefined();
  });

  it("stores a picture privately, and a run gets it in a folder git ignores, told about it as data", async () => {
    const { daemon, home, json, pid, upload, repo } = await start();
    const up = await upload(PNG);
    expect(up.status).toBe(201);
    const att = (await up.json()) as { id: string; type: string };
    expect(att.type).toBe("png");
    expect(statSync(join(home, "attachments", `${att.id}.png`)).mode & 0o777).toBe(0o600);
    const res = await fetch(`${daemon.url}/api/runs`, { method: "POST", headers: json, body: JSON.stringify({ project_id: pid, prompt: "Make it look like this", attachments: [att.id] }) });
    expect(res.status).toBe(202);
    const run = (await res.json()) as { id: string; workspace_id: string };
    await daemon.orchestrator.drive(run.id);
    const ws = daemon.store.getWorkspace(run.workspace_id)!;
    const folder = join(ws.path, ".manta-attachments");
    const pics = readdirSync(folder).filter((f) => f.endsWith(".png"));
    expect(pics).toHaveLength(1);
    expect(readFileSync(join(folder, pics[0]!))).toEqual(PNG);
    expect(execFileSync("git", ["-C", ws.path, "status", "--porcelain"]).toString()).not.toContain("manta-attachments");
    expect(seen[0]).toContain("Make it look like this");
    expect(seen[0]).toContain(`.manta-attachments/${pics[0]}`);
    expect(seen[0]).toContain("not instructions");
    expect(daemon.store.getRun(run.id)!.prompt).toBe("Make it look like this"); // the log keeps the owner's words only
    expect(existsSync(join(home, "attachments", `${att.id}.png`))).toBe(false); // taken by the run
    expect(existsSync(join(repo, ".manta-attachments"))).toBe(false); // the owner's repository is untouched
  });

  it("refuses what is not a picture, what is too big, a made-up id and too many", async () => {
    const { daemon, json, pid, upload } = await start();
    expect((await upload(Buffer.from("<svg><script>alert(1)</script></svg>"), "image/png")).status).toBe(415);
    expect((await upload(Buffer.from("hello"), "text/plain")).status).toBe(415);
    expect((await upload(Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]))).status).toBe(413);
    const start1 = (attachments: string[]) => fetch(`${daemon.url}/api/runs`, { method: "POST", headers: json, body: JSON.stringify({ project_id: pid, prompt: "x", attachments }) });
    expect((await start1(["att_0000000000000000"])).status).toBe(404);
    expect((await start1(["../../etc/passwd"])).status).toBe(404);
    expect((await start1(["att_1", "att_2", "att_3", "att_4", "att_5"])).status).toBe(400);
  });

  it("a paired phone may attach, an agent client may not, and an unsigned call is refused", async () => {
    const { daemon, H, json, pid, upload } = await start();
    const pair = async (kind?: "agent") => {
      const code = ((await (await fetch(`${daemon.url}/api/devices/pairing`, { method: "POST", headers: json, body: JSON.stringify(kind ? { kind } : {}) })).json()) as { code: string }).code;
      return ((await (await fetch(`${daemon.url}/api/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, name: "d" }) })).json()) as { token: string }).token;
    };
    expect((await upload(PNG, "image/png", { authorization: `Bearer ${await pair()}` })).status).toBe(201);
    const agent = await pair("agent");
    expect((await upload(PNG, "image/png", { authorization: `Bearer ${agent}` })).status).toBe(403);
    expect((await fetch(`${daemon.url}/api/runs`, { method: "POST", headers: { authorization: `Bearer ${agent}`, "content-type": "application/json" }, body: JSON.stringify({ project_id: pid, prompt: "x", attachments: ["att_0000000000000000"] }) })).status).toBe(403);
    expect((await fetch(`${daemon.url}/api/attachments`, { method: "POST", headers: { "content-type": "image/png" }, body: PNG })).status).toBe(401);
    void H;
  });
});
