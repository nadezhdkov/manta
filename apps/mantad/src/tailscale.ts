/**
 * Best-effort look at Tailscale on this computer, so a phone can be paired without setting variables. It only reads:
 * `tailscale status --json` and `tailscale serve status --json`. Absent, stopped, slow or unreadable all mean "nothing
 * detected". It never starts, stops or configures anything (in particular it never runs `tailscale serve` for the owner).
 */
import { execFile } from "node:child_process";

export type TailscaleState =
  | "missing" //   no tailscale program (or it did not answer)
  | "stopped" //   installed, not connected to a tailnet
  | "no_serve" //  connected, but nothing yet shares Manta over HTTPS
  | "ready"; //    `tailscale serve` already proxies this port over HTTPS

export type TailscaleInfo = { state: TailscaleState; /** The tailnet name of this computer, e.g. `pc.tail1234.ts.net`. */ name?: string; /** What phones open, e.g. `https://pc.tail1234.ts.net`. */ url?: string };

const run = (bin: string, args: string[], timeoutMs: number): Promise<unknown | undefined> =>
  new Promise((resolve) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 1 << 20, windowsHide: true }, (err, stdout) => {
      if (err) return resolve(undefined);
      try {
        resolve(JSON.parse(stdout));
      } catch {
        resolve(undefined);
      }
    });
  });

const obj = (v: unknown): Record<string, unknown> | undefined => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
/** A DNS name from Tailscale (`pc.tail1234.ts.net.`), lower-cased without the trailing dot, or undefined when it is not one. */
export function tailnetName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.replace(/\.$/, "").toLowerCase();
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(name) && name.endsWith(".ts.net") ? name : undefined;
}

/** The HTTPS address of `serve status` when one of its sites proxies `/` to this daemon's port, else undefined. */
export function servedUrl(serve: unknown, name: string, port: number): string | undefined {
  const web = obj(obj(serve)?.Web);
  if (!web) return undefined;
  for (const [site, config] of Object.entries(web)) {
    const m = /^([^:]+)(?::(\d+))?$/.exec(site);
    if (!m || m[1]!.toLowerCase() !== name) continue;
    const proxy = obj(obj(obj(config)?.Handlers)?.["/"])?.Proxy;
    if (typeof proxy !== "string") continue;
    let target: URL;
    try {
      target = new URL(proxy);
    } catch {
      continue;
    }
    if (!["127.0.0.1", "localhost", "[::1]"].includes(target.hostname) || Number(target.port || 80) !== port) continue;
    const sitePort = m[2] ? Number(m[2]) : 443;
    return sitePort === 443 ? `https://${name}` : `https://${name}:${sitePort}`;
  }
  return undefined;
}

export async function detectTailscale(opts: { bin?: string; port: number; timeoutMs?: number }): Promise<TailscaleInfo> {
  const bin = opts.bin ?? "tailscale";
  const timeoutMs = opts.timeoutMs ?? 3000;
  const status = obj(await run(bin, ["status", "--json"], timeoutMs));
  if (!status) return { state: "missing" };
  const self = obj(status.Self);
  const name = tailnetName(self?.DNSName);
  if (status.BackendState !== "Running" || !name) return { state: "stopped" };
  const url = servedUrl(await run(bin, ["serve", "status", "--json"], timeoutMs), name, opts.port);
  return url ? { state: "ready", name, url } : { state: "no_serve", name };
}
