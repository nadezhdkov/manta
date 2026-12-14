import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAdapter } from "@manta/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { Daemon } from "../../mantad/src/index.ts";
import { connection, main } from "../src/index.ts";

const adapter: AgentAdapter = {
  id: "claude-code",
  capabilities: () => ({ streaming: true, ownTools: true, resumable: false, enforcement: "exact", billing: "metered" }),
  healthcheck: async () => ({ ok: true, detail: "" }),
  run: async (ctx) => (writeFileSync(join(ctx.workspace.path, "ok.txt"), "ok"), { status: "succeeded", summary: "done", artifacts: [], claims: [], usage: [] }),
  cancel: async () => {},
  stopAll: async () => {},
};
const daemons: Daemon[] = [];
afterEach(async () => {
  for (const d of daemons.splice(0)) await d.stop();
});

async function start() {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "cli-repo-")));
  const sh = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a]);
  sh("init", "-q", "-b", "main");
  writeFileSync(join(repo, "check.js"), "process.exit(require('fs').existsSync('ok.txt') ? 0 : 1)\n");
  execFileSync("mkdir", ["-p", join(repo, ".manta")]);
  writeFileSync(join(repo, ".manta/project.yaml"), `verify:\n  - name: ok\n    run: ${process.execPath} check.js\n    required: true\n`);
  sh("add", "-A");
  sh("commit", "-q", "-m", "init");
  const daemon = new Daemon({ home: mkdtempSync(join(tmpdir(), "cli-home-")), port: 0, adapters: [adapter] });
  daemons.push(daemon);
  await daemon.start();
  const env = { MANTA_URL: daemon.url, MANTA_TOKEN: daemon.token };
  const run = async (...argv: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await main(argv, env, { out: (l) => out.push(l), err: (l) => err.push(l), sleep: async () => {} });
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  await fetch(`${daemon.url}/api/projects`, { method: "POST", headers: { authorization: `Bearer ${daemon.token}`, "content-type": "application/json" }, body: JSON.stringify({ path: repo }) });
  return { daemon, run, env };
}

describe("manta CLI", () => {
  it("shows help without a daemon or a token", async () => {
    const out: string[] = [];
    expect(await main([], {}, { out: (l) => out.push(l), err: () => {} })).toBe(0);
    expect(out.join("\n")).toContain("manta run");
  });

  it("starts a run, follows it to the end and exits 0, and lists and shows it", async () => {
    const { run } = await start();
    expect((await run("status")).out).toContain("1 project");
    const r = await run("run", "Create", "ok.txt", "--wait", "--budget", "1");
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/\tdone\t/);
    expect(r.err).toContain("started");
    const name = r.out.split("\t")[0]!;
    expect((await run("runs")).out).toContain(name);
    const shown = await run("show", name);
    expect(shown.out).toContain("implement");
    expect(JSON.parse((await run("runs", "--json")).out)[0].name).toBe(name);
  });

  it("asks which project when there are several, and refuses an unknown one", async () => {
    const { daemon, run } = await start();
    const repo2 = realpathSync(mkdtempSync(join(tmpdir(), "cli-repo2-")));
    execFileSync("git", ["-C", repo2, "init", "-q", "-b", "main"]);
    execFileSync("git", ["-C", repo2, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "i"]);
    await fetch(`${daemon.url}/api/projects`, { method: "POST", headers: { authorization: `Bearer ${daemon.token}`, "content-type": "application/json" }, body: JSON.stringify({ path: repo2 }) });
    const many = await run("run", "do it");
    expect(many.code).toBe(1);
    expect(many.err).toContain("several projects");
    expect((await run("run", "do it", "--project", "nope")).err).toContain('no project "nope"');
  });

  it("approves from the command line, and a wrong token is refused without echoing it", async () => {
    const { daemon, run, env } = await start();
    const bad = await main(["status"], { ...env, MANTA_TOKEN: "mdt_wrongwrongwrong" }, { out: () => {}, err: () => {} });
    expect(bad).toBe(2);
    const errs: string[] = [];
    await main(["status"], { ...env, MANTA_TOKEN: "secret-value-123" }, { out: () => {}, err: (l) => errs.push(l) });
    expect(errs.join("\n")).not.toContain("secret-value-123");
    expect((await run("approvals")).out).toContain("Nothing waiting");
    expect((await run("approve")).err).toContain("which approval");
  });

  it("lists a pending approval, approves it, and the run goes on to the end", async () => {
    const { daemon, run } = await start();
    const repo = (await (await fetch(`${daemon.url}/api/projects`, { headers: { authorization: `Bearer ${daemon.token}` } })).json() as Array<{ path: string }>)[0]!.path;
    const cfg = join(repo, ".manta/project.yaml");
    writeFileSync(cfg, `autonomy_level: 0\nverify:\n  - name: ok\n    run: ${process.execPath} check.js\n    required: true\n`);
    execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "autonomy 0"]);
    const started = await run("run", "Create ok.txt");
    const name = started.out.split("\t")[0]!;
    for (let i = 0; i < 50 && !(await run("approvals")).out.includes("task.start"); i++) await new Promise((r) => setTimeout(r, 100));
    const listed = await run("approvals");
    expect(listed.out).toContain("task.start");
    const id = listed.out.split("\t")[0]!;
    expect((await run("approve", id)).out).toContain("approved");
    for (let i = 0; i < 100; i++) {
      for (const a of (await run("approvals", "--json")).out === "[]" ? [] : (JSON.parse((await run("approvals", "--json")).out) as Array<{ id: string }>)) await run("approve", a.id);
      if ((await run("show", name)).out.includes("\tdone\t")) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect((await run("show", name)).out).toContain("\tdone\t");
  });

  it("says plainly when Manta is not running or there is no token, and for an unknown command", async () => {
    const down = await main(["status"], { MANTA_URL: "http://127.0.0.1:9", MANTA_TOKEN: "x" }, { out: () => {}, err: () => {} });
    expect(down).toBe(3);
    const home = mkdtempSync(join(tmpdir(), "cli-empty-"));
    const errs: string[] = [];
    expect(await main(["status"], { MANTA_HOME: home }, { out: () => {}, err: (l) => errs.push(l) })).toBe(2);
    expect(errs.join("\n")).toContain("no token");
    const { run } = await start();
    expect((await run("frobnicate")).err).toContain('unknown command "frobnicate"');
  });

  it("reads the token file of the Manta home when MANTA_TOKEN is not set", () => {
    const home = mkdtempSync(join(tmpdir(), "cli-tok-"));
    writeFileSync(join(home, "token"), "mdt_abc\n");
    expect(connection({ MANTA_HOME: home })).toEqual({ url: "http://127.0.0.1:7777", token: "mdt_abc" });
  });
});
