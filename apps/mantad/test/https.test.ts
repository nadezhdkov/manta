import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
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

/** A request whose Host header is set by hand (fetch would not let us): what `tailscale serve` forwards. */
const withHost = (daemon: Daemon, host: string, path = "/health") =>
  new Promise<number>((resolve, reject) => {
    const port = Number(new URL(daemon.url).port);
    const req = request({ host: "127.0.0.1", port, path, headers: { host } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });

async function start(hosts: string[], https?: boolean) {
  const home = mkdtempSync(join(tmpdir(), "mantad-https-"));
  const serverDir = join(home, "vscode");
  mkdirSync(join(serverDir, "bin"), { recursive: true });
  writeFileSync(join(serverDir, "bin", "openvscode-server"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const daemon = new Daemon({ home, port: 0, adapters: [adapter], hosts, ...(https !== undefined ? { https } : {}), code: { serverDir } });
  daemons.push(daemon);
  await daemon.start();
  return daemon;
}

describe("the tailnet name without nginx (direct mode)", () => {
  it("answers for a host named in MANTA_HOSTS, and refuses any other", async () => {
    const d = await start(["arkhe.tail1234.ts.net"]);
    expect(await withHost(d, "arkhe.tail1234.ts.net")).toBe(200);
    expect(await withHost(d, "ARKHE.tail1234.ts.net:443")).toBe(200);
    expect(await withHost(d, "evil.example")).toBe(403);
    expect(await withHost(d, "127.0.0.1")).toBe(200);
  });

  it("refuses the tailnet name when it is not configured", async () => {
    const d = await start([]);
    expect(await withHost(d, "arkhe.tail1234.ts.net")).toBe(403);
  });
});

describe("cookies over HTTPS", () => {
  it("marks the editor's cookie Secure only when the owner reaches Manta over HTTPS", async () => {
    for (const [https, secure] of [[true, true], [false, false], [undefined, false]] as const) {
      const d = await start([], https);
      const cookie = d.code.setCookie("ws_x");
      expect(cookie.includes("; Secure"), `https=${https}`).toBe(secure);
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("SameSite=Strict");
    }
  });
});
