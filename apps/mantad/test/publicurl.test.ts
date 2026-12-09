import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAdapter } from "@manta/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { Daemon, parsePublicUrl } from "../src/index.ts";

const adapter: AgentAdapter = {
  id: "fake",
  capabilities: () => ({ streaming: true, ownTools: true, resumable: false, enforcement: "exact", billing: "metered" }),
  healthcheck: async () => ({ ok: true, detail: "" }),
  run: async () => ({ status: "succeeded", summary: "", artifacts: [], claims: [], usage: [] }),
  cancel: async () => {},
  stopAll: async () => {},
};

describe("MANTA_PUBLIC_URL", () => {
  it("is reduced to an origin", () => {
    expect(parsePublicUrl("https://arkhe.tail1234.ts.net")).toBe("https://arkhe.tail1234.ts.net");
    expect(parsePublicUrl("https://arkhe.tail1234.ts.net:8443/")).toBe("https://arkhe.tail1234.ts.net:8443");
    expect(parsePublicUrl("HTTP://Arkhe.Local:7777")).toBe("http://arkhe.local:7777");
  });

  it("refuses what could send a phone somewhere else or leak something", () => {
    for (const bad of ["", "not a url", "ftp://host", "javascript:alert(1)", "https://user:pw@host", "https://host/path", "https://host/?x=1", "https://host/#frag"]) {
      expect(() => parsePublicUrl(bad), bad).toThrow(/MANTA_PUBLIC_URL/);
    }
  });
});

describe("the pairing link", () => {
  const daemons: Daemon[] = [];
  afterEach(async () => {
    for (const d of daemons.splice(0)) await d.stop();
  });

  const pairing = async (publicUrl?: string) => {
    const daemon = new Daemon({ home: mkdtempSync(join(tmpdir(), "mantad-pub-")), port: 0, adapters: [adapter], ...(publicUrl ? { publicUrl } : {}) });
    daemons.push(daemon);
    await daemon.start();
    const res = await fetch(`${daemon.url}/api/devices/pairing`, { method: "POST", headers: { authorization: `Bearer ${daemon.token}` } });
    return (await res.json()) as { code: string; link?: string };
  };

  it("is built from the public address, whatever address the owner used", async () => {
    const { code, link } = await pairing("https://arkhe.tail1234.ts.net:8443/");
    expect(link).toBe(`https://arkhe.tail1234.ts.net:8443/sign-in?code=${code}`);
  });

  it("is absent when the daemon does not know its public address", async () => {
    expect((await pairing()).link).toBeUndefined();
  });
});
